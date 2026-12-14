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

export async function getRepoStats(
	repo: string,
	{ container = false }: { container?: boolean } = {},
) {
	const [stars, releases, pulls] = await Promise.all([
		settle("stars", fetchStars(repo)),
		settle("release downloads", fetchReleaseDownloads(repo)),
		container ? settle("container pulls", fetchContainerPulls(repo)) : 0,
	]);
	const downloads =
		releases === undefined || pulls === undefined
			? undefined
			: releases + pulls;
	return {
		stars: stars === undefined ? undefined : formatCount(stars),
		downloads:
			downloads === undefined || downloads === 0
				? undefined
				: formatCount(downloads),
	};
}
