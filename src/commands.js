import vscode from "vscode";
import { lspTool, reinstallLSP, checkUpdate, restartServer } from "./lsp";
import { fmtTool, checkC3FmtUpdate } from "./c3fmt";
import { setupFormat } from "./format";
import { formatterChoice } from "./utils";
import { Source } from "./tools";

// Manual entry points for the two managed binaries. Everything here is also done
// automatically on activation; these exist for the cases automation cannot reach:
// an update notification that was dismissed or missed (there is no way to bring it
// back short of restarting VSCode), and an install that is present but damaged,
// which no version comparison will ever decide to replace.
//
// Both are reachable from the command palette and from the command links in the
// `c3.lsp.path` / `c3.format.path` setting descriptions, which the settings UI
// renders as clickable links.

// Downloads run inside a progress notification and take a while, so a second
// invocation while one is in flight would put two downloads on the same install
// directory. The guard covers both commands: a check can end in an install too.
let inFlight = false;

export function registerCommands(context) {
    context.subscriptions.push(
        vscode.commands.registerCommand("c3.reinstallTools", () => runExclusive(() => reinstallTools(context))),
        vscode.commands.registerCommand("c3.checkForUpdates", () => runExclusive(() => checkForUpdates(context))),
    );
}

async function runExclusive(action) {
    if (inFlight) {
        vscode.window.showInformationMessage("A C3 tool download is already in progress.");
        return;
    }

    inFlight = true;
    try {
        await action();
    } catch (err) {
        // Downloads throw on network errors, and a command's rejection would
        // otherwise surface as a bare "running the contributed command failed".
        console.log("C3 tool command failed:", err);
        vscode.window.showErrorMessage(`C3: ${err?.message || err}`);
    } finally {
        inFlight = false;
    }
}

// Per-tool actions for the commands.
function toolEntries(context) {
    return [
        {
            tool: lspTool,
            enabled: () => Boolean(vscode.workspace.getConfiguration("c3.lsp").get("enable")),
            // The running client still holds the replaced binary.
            reinstall: async () => {
                const ok = await reinstallLSP(context);
                if (ok) await restartServer(context);
                return ok;
            },
            check: () => checkUpdate(context),
            afterUpdate: async () => {},
        },
        {
            tool: fmtTool,
            enabled: () => formatterChoice() === "c3fmt",
            // Re-register the formatter with the new path.
            reinstall: async () => {
                const ok = Boolean(await fmtTool.install(context));
                if (ok) await setupFormat(context);
                return ok;
            },
            check: () => checkC3FmtUpdate(context),
            afterUpdate: () => setupFormat(context),
        },
    ];
}

// Deletes and re-downloads the managed binaries, whatever versions are installed.
async function reinstallTools(context) {
    const results = [];

    for (const entry of toolEntries(context)) {
        if (!entry.enabled()) continue;
        const { name } = entry.tool;

        let bin = entry.tool.resolve(context);
        if (bin?.source === Source.CUSTOM) {
            if (!(await useManagedBinary(entry.tool))) {
                results.push(`${name} left on its custom path`);
                continue;
            }
            bin = entry.tool.resolve(context);
        }
        // PATH shadows the managed copy.
        if (bin?.source === Source.PATH) {
            results.push(`${name} is used from PATH`);
            continue;
        }

        const installed = await entry.reinstall();
        results.push(installed ? `${name} re-downloaded` : `${name} could not be re-downloaded`);
    }

    report(results, "Nothing to re-download: both C3 tools are disabled.");
}

// Checks the tools for updates and reports the result, even when up to date.
async function checkForUpdates(context) {
    const results = [];

    for (const entry of toolEntries(context)) {
        if (!entry.enabled()) continue;
        const result = await entry.check();
        results.push(describeCheck(result));
        if (result?.state === "updated") await entry.afterUpdate();
    }

    report(results, "Nothing to check: both C3 tools are disabled.");
}

// A custom path shadows the managed install: offer to clear it.
async function useManagedBinary(tool) {
    const choice = await vscode.window.showWarningMessage(
        `${tool.name} is pinned to a custom binary by the ${tool.settingId} setting. ` +
        `Clear it and download the version this extension manages?`,
        "Clear and download",
        "Keep custom path",
    );
    if (choice !== "Clear and download") return false;

    await tool.clearCustomPath();
    return true;
}

function describeCheck(result) {
    switch (result?.state) {
        case "current": return `${result.tool} is up to date (${result.current})`;
        case "updated": return `${result.tool} updated to ${result.latest}`;
        case "available": return `${result.tool} ${result.latest} is available`;
        case "missing": return `${result.tool} is not installed`;
        case "path": return `${result.tool} is used from PATH (${result.current})`;
        case "custom": return `${result.tool} is used from its custom path (${result.current})`;
        // "unknown": the release could not be fetched or the binary could not be
        // asked its version. Both paths report the specifics themselves.
        default: return `${result?.tool ?? "tool"}: could not be checked`;
    }
}

// One notification for both tools: two popups for one command reads as a bug, and
// the individual failures have already had their own error messages.
function report(results, emptyMessage) {
    if (results.length === 0) {
        vscode.window.showInformationMessage(emptyMessage);
        return;
    }

    vscode.window.showInformationMessage(`C3: ${results.join(" · ")}.`);
}
