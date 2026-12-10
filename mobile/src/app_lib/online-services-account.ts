import { signDeviceChallenge } from "@cryptex-industries/vault-core/vault-utils/device-signing-key";
import { signMlDsaNatively } from "@/crypto/ml-dsa";
import { trpc } from "@/utils/trpc";

/** Deletes the signed-in account. The server cancels a Stripe subscription, not a Google Play or App Store one. */
export async function deleteOnlineServicesAccount(privateKeyJWK: string) {
    const challenge = await trpc.v1.user.deleteChallenge.mutate();
    const { signature, pqSignature } = await signDeviceChallenge(
        privateKeyJWK,
        Uint8Array.fromBase64(challenge.challenge),
        "delete",
        signMlDsaNatively,
    );
    await trpc.v1.user.delete.mutate({
        challengeId: challenge.challengeId,
        signature,
        pqSignature,
    });
}
