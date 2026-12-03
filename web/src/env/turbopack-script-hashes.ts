import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
    type BuildManifest,
    getTurbopackChunkGroupBootstrap,
} from "next/dist/server/get-page-files";
import { htmlEscapeJsonString } from "next/dist/shared/lib/htmlescape";

/**
 * Turbopack production builds put one inline bootstrap script on every page,
 * built from the build manifest. Hash them the way Next's _document renders
 * them so script-src can allow exactly these scripts. Dev builds have none.
 */
const readScriptHashes = () => {
    const manifest = JSON.parse(
        readFileSync(join(process.cwd(), ".next/build-manifest.json"), "utf8"),
    ) as BuildManifest;
    const params = manifest.pagesChunkGroupBootstrapParams;
    const global = manifest.chunkLoadingGlobal;
    if (!params || !global) return "";

    return Object.keys(params)
        .map((page) => {
            const script = getTurbopackChunkGroupBootstrap(params, global, [
                "/_app",
                page,
            ])!;
            const digest = createHash("sha256")
                .update(htmlEscapeJsonString(script))
                .digest("base64");
            return `'sha256-${digest}'`;
        })
        .join(" ");
};

let cached: string | undefined;
export const turbopackScriptHashes = () =>
    process.env.NODE_ENV === "development"
        ? ""
        : (cached ??= readScriptHashes());
