#!/usr/bin/env node
'use strict';

/**
 * Generates README.md for a GitHub profile from profile.config.json.
 * Requires Node.js 18 or later (built-in fetch).
 *
 * Optional environment variables: GITHUB_TOKEN, GITHUB_USERNAME
 */

const fs = require('node:fs/promises');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT_DIR, 'profile.config.json');
const README_PATH = path.join(ROOT_DIR, 'README.md');
const GITHUB_API = 'https://api.github.com';
const REQUEST_TIMEOUT_MS = 15_000;

/* ---------- Configuration ---------- */

async function loadConfig() {
  let config;

  try {
    config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
  } catch (error) {
    throw new Error(`Could not load ${CONFIG_PATH}: ${error.message}`);
  }

  const username = process.env.GITHUB_USERNAME || config.username;

  if (!username) {
    throw new Error('Set "username" in profile.config.json or GITHUB_USERNAME.');
  }

  return { ...config, username, name: config.name || username };
}

/* ---------- GitHub API ---------- */

async function requestJson(url) {
  const token = process.env.GITHUB_TOKEN;

  const response = await fetch(url, {
    headers: {
      'User-Agent': 'profile-readme-generator',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(token && { Authorization: `Bearer ${token}` })
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  if (!response.ok) {
    throw new Error(`GitHub API request failed (${response.status}): ${url}`);
  }

  return response.json();
}

// Required data: any failure aborts, so a good README is never overwritten with zeros.
async function fetchRepositories(username) {
  const repos = [];

  for (let page = 1; ; page += 1) {
    const batch = await requestJson(
      `${GITHUB_API}/users/${encodeURIComponent(username)}/repos?type=owner&per_page=100&page=${page}`
    );

    repos.push(...batch);

    if (batch.length < 100) return repos;
  }
}

// Optional data: a failure returns null and the metric is left out.
async function searchCount(type, query) {
  try {
    const data = await requestJson(
      `${GITHUB_API}/search/${type}?q=${encodeURIComponent(query)}&per_page=1`
    );
    return data.total_count;
  } catch (error) {
    console.warn(`Warning: ${error.message}`);
    return null;
  }
}

async function fetchLanguages(repos, excluded) {
  const totals = {};

  // Small batches keep within GitHub's secondary rate limits.
  for (let i = 0; i < repos.length; i += 8) {
    const results = await Promise.all(
      repos.slice(i, i + 8).map(repo => requestJson(repo.languages_url))
    );

    for (const result of results) {
      for (const [language, bytes] of Object.entries(result)) {
        if (!excluded.has(language.toLowerCase())) {
          totals[language] = (totals[language] || 0) + bytes;
        }
      }
    }
  }

  return totals;
}

async function getStats(config) {
  const { username, settings = {} } = config;

  const repos = (await fetchRepositories(username))
    .filter(repo => !settings.excludeForks || !repo.fork);

  const excluded = new Set(
    (settings.excludeLanguages || []).map(name => name.toLowerCase())
  );

  const [languages, commits, pullRequests, issues] = await Promise.all([
    fetchLanguages(repos, excluded),
    searchCount('commits', `author:${username} is:public`),
    searchCount('issues', `author:${username} type:pr is:public`),
    searchCount('issues', `author:${username} type:issue is:public`)
  ]);

  const totalBytes = Object.values(languages).reduce((sum, n) => sum + n, 0);

  return {
    repositories: repos.length,
    stars: repos.reduce((sum, repo) => sum + repo.stargazers_count, 0),
    commits,
    pullRequests,
    issues,
    languages: Object.entries(languages)
      .sort((a, b) => b[1] - a[1])
      .slice(0, settings.topLanguagesCount || 6)
      .map(([name, bytes]) => ({ name, percent: (bytes / totalBytes) * 100 }))
  };
}

/* ---------- Rendering helpers ---------- */

const escapeHtml = value =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const tableCell = value => String(value).replace(/\|/g, '\\|');

const formatNumber = value => value.toLocaleString('en-US');

function progressBar(percent, width = 24) {
  const filled = Math.max(0, Math.min(width, Math.round((percent / 100) * width)));
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

// shields.io treats "-" and "_" as separators, so they are doubled.
function socialBadge(link, color) {
  const label = encodeURIComponent(
    link.label.replace(/-/g, '--').replace(/_/g, '__')
  );
  const logo = link.icon ? `&logo=${encodeURIComponent(link.icon)}&logoColor=white` : '';
  const src = `https://img.shields.io/badge/${label}-${color}?style=flat-square${logo}`;

  return `<a href="${escapeHtml(link.url)}"><img alt="${escapeHtml(link.label)}" src="${escapeHtml(src)}"></a>`;
}

/* ---------- Sections ---------- */

function renderHeader(config) {
  const color = encodeURIComponent(config.theme?.badgeColor || '24292f');

  const badges = [
    ...(config.socialLinks || []).map(link => socialBadge(link, color)),
    ...(config.customBadges || []).map(
      badge => `<img alt="${escapeHtml(badge.label)}" src="${escapeHtml(badge.url)}">`
    )
  ];

  return [
    '<div align="center">',
    `<h1>${escapeHtml(config.name)}</h1>`,
    config.role && `<p><strong>${escapeHtml(config.role)}</strong></p>`,
    config.greeting && `<p>${escapeHtml(config.greeting)}</p>`,
    badges.length && `<p>\n${badges.join('\n')}\n</p>`,
    '</div>'
  ].filter(Boolean).join('\n');
}

function renderAbout(config) {
  const about = config.about || {};

  const rows = [
    ['Location', about.location],
    ['Education', about.education],
    ['Current focus', about.currently],
    ['Learning', about.learning]
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => `| **${label}** | ${tableCell(value)} |`);

  const table = rows.length ? ['| | |', '|---|---|', ...rows].join('\n') : '';
  const body = [config.bio, table].filter(Boolean).join('\n\n');

  return body && `## About\n\n${body}`;
}

function renderTechStack(config) {
  if (!config.techStack?.length) return '';

  const icons = config.techStack.map(encodeURIComponent).join(',');
  const url = theme => `https://skillicons.dev/icons?i=${icons}&amp;perline=10&amp;theme=${theme}`;

  return `## Technology

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="${url('dark')}">
  <img alt="${escapeHtml(config.techStack.join(', '))}" src="${url('light')}">
</picture>`;
}

function renderActivity(stats) {
  const metrics = [
    ['Public repositories', stats.repositories],
    ['Stars earned', stats.stars],
    ['Public commits', stats.commits],
    ['Pull requests', stats.pullRequests],
    ['Issues', stats.issues]
  ].filter(([, value]) => typeof value === 'number');

  return [
    '## GitHub activity',
    '',
    `| ${metrics.map(([label]) => label).join(' | ')} |`,
    `|${metrics.map(() => ':---:').join('|')}|`,
    `| ${metrics.map(([, value]) => `**${formatNumber(value)}**`).join(' | ')} |`
  ].join('\n');
}

function renderLanguages({ languages }) {
  if (!languages.length) return '';

  return [
    '## Languages',
    '',
    'Share of code across public repositories.',
    '',
    '| Language | Distribution | Share |',
    '|:---|:---|---:|',
    ...languages.map(
      ({ name, percent }) =>
        `| ${tableCell(name)} | \`${progressBar(percent)}\` | ${percent.toFixed(1)}% |`
    )
  ].join('\n');
}

function renderReadme(config, stats) {
  const sections = [
    '<!-- Auto-generated by scripts/generate-readme.js. Edit profile.config.json instead. -->',
    renderHeader(config),
    renderAbout(config),
    renderTechStack(config),
    renderActivity(stats),
    renderLanguages(stats)
  ];

  return `${sections.filter(Boolean).join('\n\n')}\n`;
}

/* ---------- Entry point ---------- */

async function main() {
  const config = await loadConfig();
  const stats = await getStats(config);

  await fs.writeFile(README_PATH, renderReadme(config, stats), 'utf8');
  console.log('README.md generated successfully.');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
