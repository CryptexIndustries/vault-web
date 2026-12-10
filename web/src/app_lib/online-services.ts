import { z } from "zod";
import { toast } from "sonner";
import { signDeviceChallenge } from "@cryptex-industries/vault-core/vault-utils/device-signing-key";
import { trpc } from "../utils/trpc";
import { onlineServicesLog } from "../utils/logging";

//#region Sign up
export const signUpFormSchema = z.object({
    captchaToken: z.string().min(1, "Captcha is required."),
});
export type SignUpFormSchemaType = z.infer<typeof signUpFormSchema>;
//#endregion Sign up

//#region Account
/** Deletes the signed-in account. The server cancels a Stripe subscription, not a Google Play one. */
export async function deleteOnlineServicesAccount(privateKeyJWK: string) {
    const challenge = await trpc.v1.user.deleteChallenge.mutate();
    const { signature, pqSignature } = await signDeviceChallenge(
        privateKeyJWK,
        Uint8Array.fromBase64(challenge.challenge),
        "delete",
    );
    await trpc.v1.user.delete.mutate({
        challengeId: challenge.challengeId,
        signature,
        pqSignature,
    });
}
//#endregion Account

//#region Subscription
export type CheckoutTier = "premiumMonthly" | "premiumYearly";

export async function fetchCheckoutClientSecret(
    tier: CheckoutTier = "premiumMonthly",
): Promise<string> {
    const clientSecret = await trpc.v1.payment.checkoutSession.query({ tier });

    if (!clientSecret?.length) {
        throw new Error("Failed to start checkout.");
    }

    return clientSecret;
}

export const openCustomerPortal = async () => {
    try {
        const customerPortalURL =
            await trpc.v1.payment.customerPortal.query(undefined);

        if (customerPortalURL) {
            window.open(customerPortalURL, "_blank", "noopener,noreferrer");
            return;
        }

        toast.error("Billing portal is not available yet.");
    } catch {
        toast.error("Could not open billing portal.");
    }
};

const SUBSCRIPTION_ACTIVATION_POLL_MS = 500;
const SUBSCRIPTION_ACTIVATION_MAX_ATTEMPTS = 120;

function throwIfCheckoutFinalizationAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw new DOMException("Checkout finalization aborted", "AbortError");
    }
}

async function delayForSubscriptionPoll(
    ms: number,
    signal?: AbortSignal,
): Promise<void> {
    throwIfCheckoutFinalizationAborted(signal);

    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);

        const onAbort = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            reject(
                new DOMException("Checkout finalization aborted", "AbortError"),
            );
        };

        signal?.addEventListener("abort", onAbort);
    });

    throwIfCheckoutFinalizationAborted(signal);
}

async function waitForPaidSubscription(signal?: AbortSignal) {
    for (
        let attempt = 0;
        attempt < SUBSCRIPTION_ACTIVATION_MAX_ATTEMPTS;
        attempt++
    ) {
        throwIfCheckoutFinalizationAborted(signal);

        const subscription = await trpc.v1.payment.subscription.query();
        if (subscription.nonFree) {
            return subscription;
        }

        if (attempt + 1 >= SUBSCRIPTION_ACTIVATION_MAX_ATTEMPTS) {
            break;
        }

        await delayForSubscriptionPoll(SUBSCRIPTION_ACTIVATION_POLL_MS, signal);
    }

    return null;
}

async function refreshCheckoutClientState(
    options?: FinalizeCheckoutCompletionOptions,
): Promise<void> {
    const { syncOnlineServicesRemoteConfiguration } =
        await import("./auth-session");
    await syncOnlineServicesRemoteConfiguration();
    await options?.onSynced?.();
}

export type FinalizeCheckoutCompletionOptions = {
    onSynced?: () => void | Promise<void>;
    /** When aborted (e.g. account dialog closed), polling stops silently. */
    signal?: AbortSignal;
};

export type CheckoutTrpcUtils = {
    v1: {
        payment: {
            subscription: {
                invalidate: () => Promise<void>;
                refetch: () => Promise<unknown>;
            };
            customerPortal: {
                invalidate: () => Promise<void>;
            };
        };
        user: {
            configuration: {
                invalidate: () => Promise<void>;
                refetch: () => Promise<unknown>;
            };
        };
    };
};

/** Invalidate and refetch subscription + configuration after checkout. */
export async function refreshCheckoutTrpcCaches(
    utils: CheckoutTrpcUtils,
): Promise<void> {
    await utils.v1.payment.subscription.invalidate();
    await utils.v1.user.configuration.invalidate();
    await utils.v1.payment.customerPortal.invalidate();
    await Promise.all([
        utils.v1.payment.subscription.refetch(),
        utils.v1.user.configuration.refetch(),
    ]);
}

/** Poll until webhook tier is visible, refresh client caches, then toast. */
export async function finalizeCheckoutCompletion(
    options?: FinalizeCheckoutCompletionOptions,
): Promise<void> {
    const toastId = toast.loading("Activating Online Services...");

    try {
        throwIfCheckoutFinalizationAborted(options?.signal);

        const activated = await waitForPaidSubscription(options?.signal);
        await refreshCheckoutClientState(options);

        if (activated) {
            toast.success(
                activated.status === "trialing"
                    ? "Free trial started."
                    : "Subscription upgraded.",
                { id: toastId },
            );
            return;
        }

        toast.message(
            "Checkout complete. Your plan may take a moment to update.",
            {
                id: toastId,
            },
        );
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
            toast.dismiss(toastId);
            return;
        }

        toast.error("Could not confirm subscription update.", { id: toastId });
        onlineServicesLog.error("Checkout finalization failed", { error });
    }
}
//#endregion Subscription

//#region Online Services - Synchronization
export { constructLinkPresenceChannelName } from "@cryptex-industries/vault-core/presence";
//#endregion Online Services
