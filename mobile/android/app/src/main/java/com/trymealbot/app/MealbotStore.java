package com.trymealbot.app;

import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClient.BillingResponseCode;
import com.android.billingclient.api.BillingClient.ProductType;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingFlowParams.ProductDetailsParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.ProductDetails.PricingPhase;
import com.android.billingclient.api.ProductDetails.SubscriptionOfferDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryProductDetailsParams.Product;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONException;

/**
 * The subscription through Google Play. The page's half is frontend/src/appstore/mealbotStore.ts,
 * the iPhone's is mobile/meal-store, and what each method has to do is in docs/mobile-apps.md, "The
 * MealbotStore plugin". It sells and lists, and decides nothing: our server asks Google itself.
 *
 * Google answers on threads of its own, so everything here goes to the main one first.
 */
@CapacitorPlugin
public class MealbotStore extends Plugin {

    /** Google has a product with base plans, the page has one id for both: "product:base-plan". */
    private static final Pattern ID = Pattern.compile("([^:]+):[^:]+");
    private static final Pattern PERIOD = Pattern.compile("P(\\d+)([DWMY])");

    private record Offer(String id, ProductDetails product, SubscriptionOfferDetails plan) {}

    private BillingClient google;
    /** Who waits for the connection. */
    private final List<Consumer<BillingResult>> waiting = new ArrayList<>();
    /** The purchase that Google's window is open for. */
    private PluginCall buying;

    @Override
    public void load() {
        google = BillingClient.newBuilder(getContext())
            .setListener((result, purchases) -> onMain(() -> bought(result, purchases)))
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .enableAutoServiceReconnection()
            .build();
    }

    @Override
    protected void handleOnDestroy() {
        google.endConnection();
    }

    @PluginMethod
    public void getProducts(PluginCall call) throws JSONException {
        JSArray ids = call.getArray("ids");
        offers(call, ids == null ? List.of() : ids.toList(), (found) -> {
            JSArray products = new JSArray();
            for (Offer offer : found) {
                List<PricingPhase> prices = offer.plan.getPricingPhases().getPricingPhaseList();
                PricingPhase price = prices.get(prices.size() - 1);
                Matcher period = PERIOD.matcher(price.getBillingPeriod());
                if (!period.matches()) continue;
                String unit = switch (period.group(2)) {
                    case "D" -> "day";
                    case "W" -> "week";
                    case "M" -> "month";
                    default -> "year";
                };
                products.put(
                    new JSObject()
                        .put("id", offer.id)
                        .put("price", price.getFormattedPrice())
                        .put("period", new JSObject().put("unit", unit).put("value", Integer.parseInt(period.group(1))))
                );
            }
            call.resolve(new JSObject().put("products", products));
        });
    }

    @PluginMethod
    public void purchase(PluginCall call) {
        String account = call.getString("appAccountToken", "");
        try {
            UUID.fromString(account);
        } catch (IllegalArgumentException e) {
            call.reject("appAccountToken must be a UUID", "BAD_INPUT");
            return;
        }
        offers(call, List.of(call.getString("productId", "")), (found) -> {
            if (found.isEmpty()) {
                call.reject("Google Play does not know this product", "NOT_FOUND");
                return;
            }
            if (buying != null) buying.reject("Another purchase was started", "FAILED");
            buying = call;
            Offer offer = found.get(0);
            BillingResult opened = google.launchBillingFlow(
                getActivity(),
                BillingFlowParams.newBuilder()
                    .setProductDetailsParamsList(
                        List.of(
                            ProductDetailsParams.newBuilder()
                                .setProductDetails(offer.product)
                                .setOfferToken(offer.plan.getOfferToken())
                                .build()
                        )
                    )
                    .setObfuscatedAccountId(account)
                    .build()
            );
            if (opened.getResponseCode() != BillingResponseCode.OK) bought(opened, null);
        });
    }

    /** How a purchase ended. Google also says so with no window of ours open: one was paid for later. */
    private void bought(BillingResult result, List<Purchase> purchases) {
        PluginCall call = buying;
        buying = null;
        int code = result.getResponseCode();
        if (call == null) {
            if (code == BillingResponseCode.OK) notifyListeners("transactionsChanged", new JSObject());
        } else if (code == BillingResponseCode.USER_CANCELED) {
            call.resolve(new JSObject().put("status", "cancelled"));
        } else if (code == BillingResponseCode.ITEM_ALREADY_OWNED) {
            // This Google account has one, maybe for another Mealbot account. The server knows.
            owned(call, (transactions) -> answer(call, transactions));
        } else if (code == BillingResponseCode.OK && purchases != null) {
            answer(call, transactions(purchases));
        } else {
            refuse(call, result);
        }
    }

    /** Bought but not listed means that the money is still on its way: cash, or a slow bank. */
    private void answer(PluginCall call, JSArray transactions) {
        Object first = transactions.opt(0);
        call.resolve(
            first == null
                ? new JSObject().put("status", "pending")
                : new JSObject().put("status", "purchased").put("transaction", first)
        );
    }

    @PluginMethod
    public void currentTransactions(PluginCall call) {
        connected(call, () ->
            owned(call, (transactions) -> call.resolve(new JSObject().put("transactions", transactions)))
        );
    }

    /** Google Play needs no sign-in for it, unlike Apple. */
    @PluginMethod
    public void restore(PluginCall call) {
        currentTransactions(call);
    }

    /** Nothing to do: our server tells Google itself that it has the purchase. */
    @PluginMethod
    public void finish(PluginCall call) {
        call.resolve();
    }

    private void owned(PluginCall call, Consumer<JSArray> then) {
        google.queryPurchasesAsync(
            QueryPurchasesParams.newBuilder().setProductType(ProductType.SUBS).build(),
            (result, purchases) -> onMain(() -> {
                if (result.getResponseCode() == BillingResponseCode.OK) then.accept(transactions(purchases));
                else refuse(call, result);
            })
        );
    }

    private static JSArray transactions(List<Purchase> purchases) {
        JSArray paid = new JSArray();
        for (Purchase purchase : purchases) {
            if (purchase.getPurchaseState() != Purchase.PurchaseState.PURCHASED) continue;
            String token = purchase.getPurchaseToken();
            paid.put(new JSObject().put("id", token).put("proof", token));
        }
        return paid;
    }

    private void offers(PluginCall call, List<String> ids, Consumer<List<Offer>> then) {
        Set<String> names = new HashSet<>();
        for (String id : ids) {
            Matcher parts = ID.matcher(id);
            if (parts.matches()) names.add(parts.group(1));
        }
        if (names.isEmpty()) {
            call.reject("An id is a product and its base plan, product:base-plan", "BAD_INPUT");
            return;
        }
        List<Product> asked = new ArrayList<>();
        for (String name : names) {
            asked.add(Product.newBuilder().setProductId(name).setProductType(ProductType.SUBS).build());
        }
        connected(call, () ->
            google.queryProductDetailsAsync(
                QueryProductDetailsParams.newBuilder().setProductList(asked).build(),
                (result, answer) -> onMain(() -> {
                    if (result.getResponseCode() != BillingResponseCode.OK) {
                        refuse(call, result);
                        return;
                    }
                    List<Offer> found = new ArrayList<>();
                    for (ProductDetails product : answer.getProductDetailsList()) {
                        for (SubscriptionOfferDetails plan : product.getSubscriptionOfferDetails()) {
                            String id = product.getProductId() + ":" + plan.getBasePlanId();
                            // With an offer id it is a discount on the plan. We have none.
                            if (plan.getOfferId() == null && ids.contains(id)) found.add(new Offer(id, product, plan));
                        }
                    }
                    then.accept(found);
                })
            )
        );
    }

    /**
     * Google Play takes one request to connect at a time, and the page can ask for two things at
     * once. Later drops it repairs by itself.
     */
    private void connected(PluginCall call, Runnable then) {
        onMain(() -> {
            if (google.isReady()) {
                then.run();
                return;
            }
            waiting.add((result) -> {
                if (result.getResponseCode() == BillingResponseCode.OK) then.run();
                else refuse(call, result);
            });
            if (waiting.size() > 1) return;
            google.startConnection(
                new BillingClientStateListener() {
                    @Override
                    public void onBillingSetupFinished(BillingResult result) {
                        onMain(() -> goOn(result));
                    }

                    @Override
                    public void onBillingServiceDisconnected() {
                        int code = BillingResponseCode.SERVICE_DISCONNECTED;
                        onMain(() -> goOn(BillingResult.newBuilder().setResponseCode(code).build()));
                    }
                }
            );
        });
    }

    private void goOn(BillingResult result) {
        List<Consumer<BillingResult>> all = new ArrayList<>(waiting);
        waiting.clear();
        for (Consumer<BillingResult> one : all) one.accept(result);
    }

    private static void refuse(PluginCall call, BillingResult result) {
        call.reject("Google Play: " + result.getResponseCode() + " " + result.getDebugMessage(), "FAILED");
    }

    private void onMain(Runnable work) {
        getActivity().runOnUiThread(work);
    }
}
