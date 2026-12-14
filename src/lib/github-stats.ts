import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const headers: Record<string, string> = {
	Accept: "application/vnd.github+json",
	...(import.meta.env.GITHUB_TOKEN && {
		Authorization: `Bearer ${import.meta.env.GITHUB_TOKEN}`,
	}),
};

async function githubApi<T>(path: string): Promise<T> {
	const response = await fetch(`https://api.github.com${path}`, { headers });
	if (!response.ok) {
		throw new Error(`GitHub API ${path} returned ${response.status}`);
	}
	return response.json() as Promise<T>;
}

async function fetchStars(repo: string): Promise<number> {
	const { stargazers_count } = await githubApi<{ stargazers_count: number }>(
		`/repos/${repo}`,
	);
	return stargazers_count;
}

async function fetchReleaseDownloads(repo: string): Promise<number> {
	let total = 0;
	for (let page = 1; ; page++) {
		const releases = await githubApi<
			{ assets: { download_count: number }[] }[]
		>(`/repos/${repo}/releases?per_page=100&page=${page}`);
		for (const release of releases) {
			for (const asset of release.assets) total += asset.download_count;
		}
		if (releases.length < 100) return total;
	}
}

async function fetchContainerPulls(repo: string): Promise<number> {
	const [, name] = repo.split("/");
	const url = `https://github.com/${repo}/pkgs/container/${name}`;
	const response = await fetch(url);
	if (!response.ok) throw new Error(`${url} returned ${response.status}`);
	const match = (await response.text()).match(
		/Total downloads<\/span>\s*<h3 title="(\d+)"/,
	);
	if (!match) throw new Error(`No download count found on ${url}`);
	return Number(match[1]);
}

const compact = new Intl.NumberFormat("en", {
	notation: "compact",
	maximumFractionDigits: 1,
});

function formatCount(count: number): string {
	return compact.format(count).toLowerCase();
}

async function settle<T>(label: string, promise: Promise<T>) {
	try {
		return await promise;
	} catch (error) {
		console.warn(`[github-stats] ${label}: ${(error as Error).message}`);
		return undefined;
	}
}

interface RawStats {
	stars?: number;
	downloads?: number;
}

interface CacheEntry extends RawStats {
	expiresAt: number;
}

const CACHE_FILE = join(process.cwd(), "node_modules/.cache/github-stats.json");
const HOUR_MS = 60 * 60 * 1000;
const FRESH_FOR_MS = 24 * HOUR_MS;
const RETRY_AFTER_MS = HOUR_MS;

async function readCache(): Promise<Record<string, CacheEntry>> {
	try {
		return JSON.parse(await readFile(CACHE_FILE, "utf8"));
	} catch {
		return {};
	}
}

async function writeCacheEntry(key: string, entry: CacheEntry) {
	const cache = await readCache();
	cache[key] = entry;
	await mkdir(dirname(CACHE_FILE), { recursive: true });
	await writeFile(CACHE_FILE, JSON.stringify(cache, null, "\t"));
}

async function fetchRawStats(
	repo: string,
	container: boolean,
): Promise<RawStats> {
	const [stars, releases, pulls] = await Promise.all([
		settle("stars", fetchStars(repo)),
		settle("release downloads", fetchReleaseDownloads(repo)),
		container ? settle("container pulls", fetchContainerPulls(repo)) : 0,
	]);
	const downloads =
		releases === undefined || pulls === undefined
			? undefined
			: releases + pulls;
	return { stars, downloads };
}

async function loadRawStats(key: string, repo: string, container: boolean) {
	const cached = (await readCache())[key];
	if (cached && Date.now() < cached.expiresAt) return cached;

	const fresh = await fetchRawStats(repo, container);
	const complete = fresh.stars !== undefined && fresh.downloads !== undefined;
	const entry: CacheEntry = {
		stars: fresh.stars ?? cached?.stars,
		downloads: fresh.downloads ?? cached?.downloads,
		expiresAt: Date.now() + (complete ? FRESH_FOR_MS : RETRY_AFTER_MS),
	};
	await writeCacheEntry(key, entry);
	return entry;
}

const pending = new Map<string, Promise<RawStats>>();

export async function getRepoStats(
	repo: string,
	{ container = false }: { container?: boolean } = {},
) {
	const key = `${repo}${container ? "+container" : ""}`;
	let load = pending.get(key);
	if (!load) {
		load = loadRawStats(key, repo, container).finally(() =>
			pending.delete(key),
		);
		pending.set(key, load);
	}
	const { stars, downloads } = await load;
	return {
		stars: stars === undefined ? undefined : formatCount(stars),
		downloads: downloads ? formatCount(downloads) : undefined,
	};
}
