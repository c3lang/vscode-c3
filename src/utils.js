import { getBuffer } from "./http";
import decompress from "decompress";
import path from "path";
import fs from "fs";
import { promisify } from "util";
import vscode from "vscode";

const chmod = promisify(fs.chmod);

// True when `binPath` sits inside this extension's globalStorage, i.e. it is a
// binary we downloaded and therefore own, rather than a custom build the user
// deliberately pointed us at.
export function isManagedPath(context, binPath) {
	if (!binPath) return false;
	const root = path.resolve(context.globalStorageUri.fsPath);
	const resolved = path.resolve(binPath);
	return resolved === root || resolved.startsWith(root + path.sep);
}

// Whether to check for new releases of the managed binaries on startup. One setting
// for both tools: `c3.lsp.checkForUpdate` and `c3.format.checkForUpdate` were
// replaced by it outright, so a value left over in either of those is ignored.
export function shouldCheckForUpdate() {
	return Boolean(vscode.workspace.getConfiguration("c3.tools").get("checkForUpdate"));
}

// "c3_ls", "c3fmt" or "none".
export function formatterChoice() {
	return vscode.workspace.getConfiguration("c3.format").get("formatter");
}

// Absolute path of the executable `name` on PATH, or null.
export function findOnPath(name) {
	const file = process.platform === "win32" ? name + ".exe" : name;
	for (const dir of (process.env.PATH || "").split(path.delimiter)) {
		if (!dir) continue;
		const candidate = path.join(dir, file);
		try {
			if (fs.statSync(candidate).isFile()) {
				fs.accessSync(candidate, fs.constants.X_OK);
				return candidate;
			}
		} catch {}
	}
	return null;
}

// Bare command names are left to PATH resolution at spawn time; only absolute paths
// can be meaningfully checked here.
export async function binaryExists(binPath) {
	if (!binPath) return false;
	if (!path.isAbsolute(binPath)) return true;
	try {
		await vscode.workspace.fs.stat(vscode.Uri.file(binPath));
		return true;
	} catch {
		return false;
	}
}

export async function downloadAndExtractArtifact(
	/** e.g. `C3CLSP` */
	title,
	/** e.g. `c3lsp` */
	executableName,
	/** e.g. inside `context.globalStorageUri` */
	installDir,
	artifactUrl,
	/** The expected sha256 hash (in hex) of the artifact/tarball. */
	//sha256,
	/** Extract arguments that should be passed to `tar`. e.g. `--strip-components=1` */
	extraTarArgs,
) {
	return await vscode.window.withProgress(
		{
			title: `Installing ${title}`,
			location: vscode.ProgressLocation.Notification,
		},
		async (progress) => {
			progress.report({ message: `downloading ${title}...` });
			const data = await getBuffer(artifactUrl, {
				onProgress: ({ received, total, chunk }) => {
					if (total) {
						const increment = (chunk / total) * 100;
						progress.report({
							message: `downloading ${((received / total) * 100).toFixed()}%`,
							increment: increment,
						});
					}
				},
			});

			const zipUri = vscode.Uri.joinPath(installDir, path.basename(artifactUrl));
			// Delete old lsp folder
			await vscode.workspace.fs.delete(installDir, { recursive: true, useTrash: false }).catch((err) => {});
			await vscode.workspace.fs.createDirectory(installDir);
			await vscode.workspace.fs.writeFile(zipUri, data);

			const zip_path = zipUri.fsPath;
			const install_path = installDir.fsPath;
			// Detect archive by magic bytes: ZIP (PK\x03\x04) or gzip (\x1f\x8b)
			const isZip =
				artifactUrl.endsWith(".zip") || artifactUrl.endsWith(".tar.gz") ||
				(data.length >= 4 && data[0] === 0x50 && data[1] === 0x4B && data[2] === 0x03 && data[3] === 0x04) ||
				(data.length >= 2 && data[0] === 0x1F && data[1] === 0x8B);
			if (isZip) {
				progress.report({ message: "Extracting..." });
				const files = (await decompress(zip_path, install_path))
					.filter((file) => file.type === "file" && !file.path.startsWith("LICENSE") && !file.path.startsWith("README"));

				const bin = files.find((f) => path.basename(f.path) === executableName || path.basename(f.path) === `${executableName}.exe`) ?? files[0];
				const exePath = vscode.Uri.joinPath(installDir, bin.path).fsPath;
				await chmod(exePath, 0o755);
				return exePath;
			} else {
				// Raw binary, no extraction needed
				await chmod(zip_path, 0o755);
				return zip_path;
			}
		},
	);
}
