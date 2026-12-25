"""Feedback ticketing (6b): open a GitHub Issue in a PRIVATE tickets repo on Accept.

The code repo is PUBLIC and reports carry PII, so an accepted report becomes an Issue
in a SEPARATE PRIVATE repo (``feedback_ticket_repo``) via a token with issues:write —
where Claude reads it and helps fix it. A direct httpx call (no SDK, per the project's
simple-function bias), modelled on ``email_service``.

Only a report whose sender ticked the box in the form (``ai_consent``) gets there: what
Claude reads, Anthropic may also use for training. The admin reads the others himself.

Env-gated + best-effort: a no-op (returns None) when unconfigured, and never raises — a
ticket failure must never block or reverse the money-critical Accept/credit. The issue
references the reporter only by ``user_id`` (not their email), keeping PII out of the
ticket even though the repo is private.
"""

import logging

import httpx

from app.core.config import settings
from app.models.db_models import FeedbackReport
from app.models.feedback_schemas import FeedbackTriage, parse_context

logger = logging.getLogger(__name__)

_GITHUB_API = "https://api.github.com"
_TIMEOUT = 15.0


def ticket_configured() -> bool:
    """True when both a GitHub token and a target repo are set."""
    return bool(settings.github_token and settings.feedback_ticket_repo)


def _build_title(report: FeedbackReport, triage: FeedbackTriage | None) -> str:
    if triage is not None and triage.title:
        base = triage.title
    else:
        stripped = report.message.strip()
        base = stripped.splitlines()[0][:60] if stripped else report.kind
    return f"[{report.kind}] {base}"[:120]


def _where(report: FeedbackReport) -> list[str]:
    """Where on the screen the report was made, as a fenced block: inside a code
    fence GitHub renders no markdown and notifies no @mention, and backticks are
    swapped out so no value can close the fence."""
    context = parse_context(report.context_json)
    rows: list[str] = []
    if report.page:
        rows.append(f"screen: {report.page}")
    if context is not None:
        if context.heading:
            rows.append(f"section: {context.heading}")
        if context.element is not None:
            rows += [f"element: {context.element.description}",
                     f"selector: {context.element.tag} {context.element.selector}"]
        if context.area is not None:
            a = context.area
            rows.append(f"area: {a.width:.0f}x{a.height:.0f} at {a.x:.0f},{a.y:.0f}")
        rows.append(f"viewport: {context.viewport_width}x{context.viewport_height}, "
                    f"language {context.language}, version {context.app_version or 'unknown'}")
        rows += [f"console: {e}" for e in context.errors]
    if not rows:
        return []
    clean = [" ".join(r.replace("`", "'").split()) for r in rows]
    return ["", "### Where", "```text", *clean, "```"]


def _build_body(report: FeedbackReport, triage: FeedbackTriage | None) -> str:
    lines = [
        f"**Feedback report #{report.id}** — user_id `{report.user_id}`, kind `{report.kind}`",
        "",
        # Always there and always above the report: the report is a stranger's text
        # and may imitate this heading, so whoever works on the ticket trusts only
        # the one in this place (.claude/commands/work-tickets.md).
        "### Owner's comment",
        report.admin_comment or "_None._",
        "",
        "### Report",
        report.message,
    ]
    if triage is not None:
        lines += [
            "",
            "### AI triage (advisory)",
            f"- type: `{triage.type}` · severity: `{triage.severity}` · "
            f"actionable: `{triage.is_actionable}`",
            f"- {triage.summary}",
        ]
        if triage.repro:
            lines.append(f"- repro: {triage.repro}")
    lines += _where(report)
    if report.screenshot_base64:
        # Never the image itself — a screenshot can carry PII the module
        # docstring says to keep out of this repo, even though it's private.
        lines += ["", "📎 A screenshot was attached — view it in the admin dashboard."]
    lines += [
        "",
        "_Opened automatically on admin Accept. The reporter is referenced only by "
        "`user_id` — do not add their identity here._",
    ]
    return "\n".join(lines)


async def create_issue_for_report(
    report: FeedbackReport, triage: FeedbackTriage | None
) -> str | None:
    """Create a GitHub Issue for an accepted report; return its ``html_url`` on
    success, or None (no consent / unconfigured / failed). Never raises.

    The report message can contain user PII, so the response body is NOT logged on a
    4xx/5xx (GitHub can echo request content back) — only the status code.
    """
    if not report.ai_consent or not ticket_configured():
        return None
    title = _build_title(report, triage)
    body = _build_body(report, triage)
    transport = httpx.AsyncHTTPTransport(retries=2)
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT, transport=transport) as client:
            resp = await client.post(
                f"{_GITHUB_API}/repos/{settings.feedback_ticket_repo}/issues",
                headers={
                    "Authorization": f"Bearer {settings.github_token}",
                    "Accept": "application/vnd.github+json",
                    "X-GitHub-Api-Version": "2022-11-28",
                },
                json={"title": title, "body": body},
            )
    except httpx.HTTPError:
        logger.exception("GitHub issue create failed for feedback report %s", report.id)
        return None
    if resp.status_code >= 400:
        logger.error(
            "GitHub issue create returned %s for feedback report %s",
            resp.status_code, report.id,
        )
        return None
    try:
        url = resp.json().get("html_url")
    except Exception:
        logger.exception("GitHub issue response parse failed for report %s", report.id)
        return None
    return str(url) if isinstance(url, str) and url else None
