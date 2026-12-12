import path from "path";
import fs from "fs";
import childProcess from "child_process";
import { promisify } from "util";
import semver from "semver";
import vscode from "vscode";
import { getJson } from "./http";
import { downloadAndExtractArtifact, findOnPath } from "./utils";

const execFile = promisify(childProcess.execFile);

// Upper bound for a probe. Probes run during activation.
export const PROBE_TIMEOUT_MS = 5000;

// Origin of the binary that runs. Only MANAGED may be installed over or updated:
// the other two shadow the managed copy.
export const Source = Object.freeze({
	CUSTOM: "custom", // the `<section>.path` setting
	PATH: "path",     // found on PATH
	MANAGED: "managed", // downloaded by this extension into globalStorage
});

// Async so a binary that hangs cannot block the extension host.
export async function getVersion(binPath) {
	try {
		const { stdout } = await execFile(binPath, ["--version"], { timeout: PROBE_TIMEOUT_MS });
		const match = stdout.match(/(\d+\.\d+\.\d+)/);
		return { version: match ? semver.parse(match[1]) : null, error: null };
	} catch (err) {
		return { version: null, error: err };
	}
}

// A binary this extension downloads from GitHub releases and keeps in globalStorage,
// unless the user points it elsewhere.
export class ManagedTool {
	constructor({
		name,
		section,
		releaseApi,
		assetUrl,
		legacyInstallDirs = [],
		obsoleteInstallDirs = [],
		legacyStatePrefix = null,
	}) {
		/** Executable name, also the name shown to the user. */
		this.name = name;
		/** Settings section holding `path`, e.g. `c3.lsp`. */
		this.section = section;
		this.releaseApi = releaseApi;
		/** (release) => download URL for this platform, or null. */
		this.assetUrl = assetUrl;
		/** Earlier names of the install directory, holding the same tool: moved. */
		this.legacyInstallDirs = legacyInstallDirs;
		/** Install directories of tools this one replaced: forgotten, then deleted. */
		this.obsoleteInstallDirs = obsoleteInstallDirs;
		/** globalState key prefix used by earlier versions; migrated by migrate(). */
		this.legacyStatePrefix = legacyStatePrefix;
		this.installDir = `${name}_install`;
		this.statePath = `${name}.installedPath`;
		this.stateVersion = `${name}.installedVersion`;
	}

	get settingId() {
		return `${this.section}.path`;
	}

	config() {
		return vscode.workspace.getConfiguration(this.section);
	}

	// The binary to run: the setting, then PATH, then the managed install.
	resolve(context) {
		const configured = this.config().get("path");
		if (configured) return { path: configured, source: Source.CUSTOM };

		const onPath = findOnPath(this.name);
		if (onPath) return { path: onPath, source: Source.PATH };

		const installed = context.globalState.get(this.statePath);
		if (installed) return { path: installed, source: Source.MANAGED };

		return null;
	}

	// True when `binPath` sits inside this extension's globalStorage.
	isInStorage(context, binPath) {
		if (!binPath) return false;
		const root = path.resolve(context.globalStorageUri.fsPath);
		const resolved = path.resolve(binPath);
		return resolved === root || resolved.startsWith(root + path.sep);
	}

	installDirUri(context, dir = this.installDir) {
		return vscode.Uri.joinPath(context.globalStorageUri, dir);
	}

	// Brings state left by earlier versions in line with the current layout.
	async migrate(context) {
		const state = context.globalState;

		// globalState keys under an earlier prefix.
		if (this.legacyStatePrefix) {
			const prefix = this.legacyStatePrefix + ".";
			for (const key of state.keys()) {
				if (!key.startsWith(prefix)) continue;
				const current = `${this.name}.${key.slice(prefix.length)}`;
				if (state.get(current) === undefined) await state.update(current, state.get(key));
				await state.update(key, undefined);
			}
		}

		// Versions up to 0.3.6 stored the managed path in `<section>.path`.
		const configuration = this.config();
		const configured = configuration.get("path");
		if (configured && this.isInStorage(context, configured)) {
			// The path settings are machine-scoped: Global is the only valid target.
			await configuration.update("path", undefined, true);
			if (!state.get(this.statePath)) await state.update(this.statePath, configured);
		}

		const installed = state.get(this.statePath);
		if (!installed) return;
		const root = context.globalStorageUri.fsPath;
		const inside = (dir) => path.resolve(installed).startsWith(path.join(root, dir) + path.sep);

		// Forget a replaced tool's binary so this one gets installed.
		if (this.obsoleteInstallDirs.some(inside)) {
			await state.update(this.statePath, undefined);
			await state.update(this.stateVersion, undefined);
			return;
		}

		const legacy = this.legacyInstallDirs.find(inside);
		if (!legacy) return;
		const from = path.join(root, legacy);
		const to = path.join(root, this.installDir);
		try {
			fs.rmSync(to, { recursive: true, force: true });
			fs.renameSync(from, to);
			await state.update(this.statePath, path.join(to, path.relative(from, path.resolve(installed))));
		} catch (err) {
			// The old location still works; the next install removes it.
			console.log(`${this.name}: could not move ${from}:`, err);
		}
	}

	async fetchLatestRelease() {
		try {
			const release = await getJson(this.releaseApi, { Accept: "application/vnd.github+json" });
			return {
				version: semver.parse(release.tag_name),
				tag: release.tag_name,
				assets: release.assets || [],
			};
		} catch (err) {
			console.log(`Error fetching ${this.name} release:`, err);
			return null;
		}
	}

	// Downloads `release` (the latest when omitted) into the managed install and
	// records it. Returns the binary's path, or null after telling the user why not.
	async install(context, release) {
		if (!release) {
			release = await this.fetchLatestRelease();
			if (!release) {
				vscode.window.showErrorMessage(`Failed to fetch ${this.name} release information`);
				return null;
			}
		}

		const url = this.assetUrl(release);
		if (!url) {
			vscode.window.showErrorMessage(`No ${this.name} binary available for your platform: ${process.platform} ${process.arch}`);
			return null;
		}

		const binPath = await downloadAndExtractArtifact(this.name, this.name, this.installDirUri(context), url);
		if (!binPath) {
			vscode.window.showErrorMessage(`Failed to install ${this.name}`);
			return null;
		}

		await context.globalState.update(this.statePath, binPath);
		await context.globalState.update(this.stateVersion, release.tag);

		for (const dir of [...this.legacyInstallDirs, ...this.obsoleteInstallDirs]) {
			await vscode.workspace.fs
				.delete(this.installDirUri(context, dir), { recursive: true, useTrash: false })
				.catch(() => {});
		}

		return binPath;
	}

	// Clears the custom path so the managed install takes over.
	async clearCustomPath() {
		await this.config().update("path", undefined, true);
	}

	// Offers an update of the managed binary; `apply(release)` installs it and
	// returns whether it succeeded. Other sources are only reported.
	// `state`: missing, custom, path, unknown, current, available, updated.
	async checkForUpdate(context, apply) {
		const tool = this.name;
		const bin = this.resolve(context);
		if (!bin) return { tool, state: "missing" };
		if (bin.source !== Source.MANAGED) return { tool, state: bin.source, current: bin.path };

		const { version: current, error } = await getVersion(bin.path);
		if (!current) return { tool, state: "unknown", binary: bin, error };

		const release = await this.fetchLatestRelease();
		if (!release?.version) return { tool, state: "unknown", current };

		if (semver.gte(current, release.version)) return { tool, state: "current", current };

		const response = await vscode.window.showInformationMessage(
			`New version of ${tool} available: ${release.version}`,
			"Install",
			"Ignore",
		);
		// "Ignore", or the notification was dismissed.
		if (response !== "Install") return { tool, state: "available", current, latest: release.version };

		const updated = await apply(release);
		return { tool, state: updated ? "updated" : "unknown", current, latest: release.version };
	}
}
