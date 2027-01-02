"""The app says which of its buttons were tapped (services/feature_use.py).

The names travel in the body, never in the address, so the access logs, which do hold
IP addresses, never say what was tapped.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.rate_limit import limiter
from app.db import get_session
from app.models.db_models import User
from app.services.feature_use import count_features

router = APIRouter(prefix="/feature-use", tags=["feature-use"])


class FeatureUseBody(BaseModel):
    # One for every tap, in no order that is kept.
    names: list[Annotated[str, Field(max_length=30)]] = Field(max_length=50)


@router.post("", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("30/minute")
async def count_feature_use(
    request: Request, body: FeatureUseBody, user: User = Depends(get_current_user), session: AsyncSession = Depends(get_session),
) -> None:
    await count_features(session, body.names, ours=user.is_admin or user.is_comped)
