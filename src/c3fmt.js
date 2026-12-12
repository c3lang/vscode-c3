import { platform } from "os";
import childProcess from "child_process";
import vscode from "vscode";
import { binaryExists, shouldCheckForUpdate, formatterChoice } from "./utils";
import { ManagedTool, Source } from "./tools";

const STDIN_FILEPATH_FLAG = "--stdin-filepath";

const PLATFORM_ASSET = {
	linux: "c3fmt-linux",
	darwin: "c3fmt-macos",
	win32: "c3fmt-windows.exe",
};

export const fmtTool = new ManagedTool({
	name: "c3fmt",
	section: "c3.format",
	releaseApi: "https://api.github.com/repos/lmichaudel/c3fmt/releases/latest",
	assetUrl(release) {
		const prefix = PLATFORM_ASSET[platform()];
		if (!prefix) return null;
		// May be a raw binary or an archive.
		const asset = release.assets.find((a) => a.name.startsWith(prefix));
		return asset?.browser_download_url
			?? `https://github.com/lmichaudel/c3fmt/releases/download/${release.tag}/${prefix}`;
	},
});

// Whether `binPath` accepts --stdin-filepath, read from the binary's own help output
// rather than compared against a version floor: the flag appeared partway through the
// 0.2.x series, and across every release checked, help listing it matched actual support
// exactly. c3fmt rejects unrecognised options with a usage dump and a non-zero exit, so
// guessing wrong would turn every format request into an error. Unknown means no.
export function supportsStdinFilepath(binPath) {
	// --help itself exits non-zero, so the usage text normally arrives via the error.
	const read = (result) => `${result?.stdout ?? result ?? ""}${result?.stderr ?? ""}`;
	try {
		const output = childProcess.execFileSync(binPath, ["--help"], {
			timeout: 5000,
			stdio: ["ignore", "pipe", "pipe"],
		});
		return read(output).includes(STDIN_FILEPATH_FLAG);
	} catch (err) {
		return read(err).includes(STDIN_FILEPATH_FLAG);
	}
}

export function checkC3FmtUpdate(context) {
	return fmtTool.checkForUpdate(context, async (release) => Boolean(await fmtTool.install(context, release)));
}

export async function setupC3Fmt(context) {
	if (formatterChoice() !== "c3fmt") return;
	if (context.extensionMode === vscode.ExtensionMode.Test) return;

	await fmtTool.migrate(context);

	const formatter = fmtTool.resolve(context);

	// A non-empty setting used to be taken as proof that a formatter existed, so an
	// install deleted from globalStorage stayed broken. Check the file, not the setting.
	if (!formatter || !(await binaryExists(formatter.path))) {
		if (formatter && formatter.source !== Source.MANAGED) {
			vscode.window.showErrorMessage(
				`c3fmt was not found at ${formatter.path}. Clear the ${fmtTool.settingId} setting ` +
				`to use the formatter this extension manages.`,
			);
			return;
		}
		await fmtTool.install(context);
		return;
	}

	if (shouldCheckForUpdate()) {
		checkC3FmtUpdate(context).catch((err) => console.log("c3fmt update check failed:", err));
	}
}
