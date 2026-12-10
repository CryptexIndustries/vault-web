import { protectedProcedure } from "../../trpc";
import { z } from "zod";

export const userRouterGenerateRecoveryToken = protectedProcedure
    .output(
        z.object({
            userId: z.string(),
            token: z.string(),
        }),
    )
    .mutation(() => {
        throw new Error("api-contract stub");
    });

export const userRouterRotateRecoveryToken = protectedProcedure
    .output(
        z.object({
            userId: z.string(),
            token: z.string(),
        }),
    )
    .mutation(() => {
        throw new Error("api-contract stub");
    });

export const userRouterConfiguration = protectedProcedure
    .output(
        z.object({
            deviceId: z.string(),
            root: z.boolean(),
            canLink: z.boolean(),
            maxLinks: z.number(),
            canPromoteDevices: z.boolean(),
            managedEncryptedBackups: z.boolean(),
            passwordSharing: z.boolean(),
            sshAgentRelay: z.boolean(),
            maxSshAgents: z.number(),
            securityReportBasic: z.boolean(),
            securityReportAdvanced: z.boolean(),
            recoveryTokenCreatedAt: z.date().nullable(),
            recoveryGenerationNeeded: z.boolean(),
        }),
    )
    .query(() => {
        throw new Error("api-contract stub");
    });

export const userRouterDeleteChallenge = protectedProcedure
    .output(
        z.object({
            challengeId: z.string(),
            challenge: z.string(),
            expiresAt: z.number(),
        }),
    )
    .mutation(() => {
        throw new Error("api-contract stub");
    });

export const userRouterDelete = protectedProcedure
    .input(
        z.object({
            challengeId: z.string().min(1).max(64),
            signature: z.string().min(1).max(128),
            pqSignature: z
                .string()
                .regex(/^[A-Za-z0-9_-]{4412}$/)
                .optional(),
        }),
    )
    .output(z.boolean())
    .mutation(() => {
        throw new Error("api-contract stub");
    });
