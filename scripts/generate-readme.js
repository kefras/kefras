#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');
const configPath = path.join(rootDir, 'profile.config.json');
const readmePath = path.join(rootDir, 'README.md');
const githubApi = 'https://api.github.com';
const LANGUAGE_CONCURRENCY = 5;

// --------------------------------------------------
// CONFIGURATION
// --------------------------------------------------

async function loadConfig() {
  const raw = await fs.readFile(configPath, 'utf8');
  const config = JSON.parse(raw);

  if (!config.username) {
    throw new Error('GitHub username is missing from profile.config.json');
  }

  return config;
}

// --------------------------------------------------
// GITHUB API
// --------------------------------------------------

function getHeaders(token, extra = {}) {
  const headers = {
    'User-Agent': 'profile-readme-generator',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
}

async function requestJson(url, token, extraHeaders = {}) {
  const response = await fetch(url, {
    headers: getHeaders(token, extraHeaders),
    signal: AbortSignal.timeout(15000)
  });

  if (!response.ok) {
    throw new Error(
      `GitHub API request failed (${response.status}) for ${url}`
    );
  }

  return response.json();
}

async function safeRequestJson(url, token, extraHeaders = {}) {
  try {
    return await requestJson(url, token, extraHeaders);
  } catch (error) {
    console.warn(`GitHub API warning: ${error.message}`);
    return null;
  }
}

async function paginate(endpoint, token) {
  const results = [];
  let page = 1;

  while (true) {
    const separator = endpoint.includes('?') ? '&' : '?';

    const data = await safeRequestJson(
      `${githubApi}${endpoint}${separator}per_page=100&page=${page}`,
      token
    );

    if (!Array.isArray(data) || data.length === 0) {
      break;
    }

    results.push(...data);

    if (data.length < 100) {
      break;
    }

    page += 1;
  }

  return results;
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;

      if (index >= items.length) {
        return;
      }

      results[index] = await mapper(items[index], index);
    }
  }

  const workerCount = Math.min(concurrency, items.length);

  await Promise.all(
    Array.from({ length: workerCount }, () => worker())
  );

  return results;
}

// --------------------------------------------------
// GITHUB STATISTICS
// --------------------------------------------------

async function getStats(config) {
  const token = process.env.GITHUB_TOKEN;
  const username = process.env.GITHUB_USERNAME || config.username;
  const excludeForks = Boolean(config.settings?.excludeForks);

  const [repos, pullRequests, issues, commits] = await Promise.all([
    paginate(
      `/users/${encodeURIComponent(username)}/repos?type=owner&sort=updated`,
      token
    ),

    safeRequestJson(
      `${githubApi}/search/issues?q=author:${encodeURIComponent(username)}+type:pr+is:public&per_page=1`,
      token
    ),

    safeRequestJson(
      `${githubApi}/search/issues?q=author:${encodeURIComponent(username)}+type:issue+is:public&per_page=1`,
      token
    ),

    safeRequestJson(
      `${githubApi}/search/commits?q=author:${encodeURIComponent(username)}&per_page=1`,
      token,
      { Accept: 'application/vnd.github+json' }
    )
  ]);

  const ownedRepos = repos.filter(
    repo => !excludeForks || !repo.fork
  );

  const totalStars = ownedRepos.reduce(
    (sum, repo) => sum + (Number(repo.stargazers_count) || 0),
    0
  );

  const languageMaps = await mapWithConcurrency(
    ownedRepos,
    LANGUAGE_CONCURRENCY,
    repo => safeRequestJson(repo.languages_url, token)
  );

  const languageTotals = {};

  for (const languages of languageMaps) {
    if (
      !languages ||
      typeof languages !== 'object' ||
      Array.isArray(languages)
    ) {
      continue;
    }

    for (const [language, bytes] of Object.entries(languages)) {
      languageTotals[language] =
        (languageTotals[language] || 0) + Number(bytes || 0);
    }
  }

  const totalLanguageBytes = Object.values(languageTotals)
    .reduce((sum, bytes) => sum + bytes, 0);

  const topLanguages = Object.entries(languageTotals)
    .sort((a, b) => b[1] - a[1])
    .slice(0, config.settings?.topLanguagesCount || 8)
    .map(([name, bytes]) => ({
      name,
      bytes,
      percent: totalLanguageBytes
        ? (bytes / totalLanguageBytes) * 100
        : 0
    }));

  return {
    username,
    totalStars,
    totalRepos: ownedRepos.length,
    totalCommits: commits?.total_count || 0,
    totalPRs: pullRequests?.total_count || 0,
    totalIssues: issues?.total_count || 0,
    topLanguages
  };
}

// --------------------------------------------------
// UTILITIES
// --------------------------------------------------

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

function escapeMarkdownTable(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/[\r\n]+/g, ' ');
}

function progressBar(percent) {
  const width = 18;

  const filled = Math.max(
    0,
    Math.min(width, Math.round((percent / 100) * width))
  );

  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

const SIMPLE_ICON_ALIASES = {
  'google-chrome': 'googlechrome',
  globe: 'googlechrome',
  x: 'x',
  gmail: 'gmail',
  behance: 'behance',
  linkedin: 'linkedin'
};

function socialBadge(link) {
  const label = String(link.label || 'Link');
  const url = String(link.url || '#');
  const configuredIcon = String(link.icon || 'github').toLowerCase();

  const icon = SIMPLE_ICON_ALIASES[configuredIcon] || configuredIcon;

  const safeColor = String(link.color || '0B0F10')
    .replace(/[^a-zA-Z0-9]/g, '');

  const badgePath =
    `${encodeURIComponent(label)}-${safeColor}`;

  const badgeUrl =
    `https://img.shields.io/badge/${badgePath}?style=for-the-badge&logo=${encodeURIComponent(icon)}&logoColor=white`;

  return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><img src="${badgeUrl}" alt="${escapeHtml(label)}" height="28" /></a>`;
}

function renderLanguageRows(languages) {
  if (!languages.length) {
    return '| Not available | No language data returned | 0.0% |';
  }

  return languages.map(language =>
    `| ${escapeMarkdownTable(language.name)} | \`${progressBar(language.percent)}\` | ${language.percent.toFixed(1)}% |`
  ).join('\n');
}

// --------------------------------------------------
// FEATURED PROJECTS
// --------------------------------------------------

function getFeaturedProjects() {
  return [
    {
      name: 'Cloud Architect Portfolio',
      url: 'https://github.com/kefras/Cloud-Architect-Portfolio',
      visibility: 'Public',
      stack: 'AWS · S3 · CloudFront · Route 53 · ACM · Lambda · SES',
      description: 'A static engineering portfolio delivered through CloudFront from a private S3 origin, with Route 53 DNS, ACM HTTPS, and a serverless contact workflow using API Gateway, Lambda and SES.'
    },
    {
      name: 'NaijaEduConnect',
      url: 'https://github.com/kefras/NaijaEduConnect',
      visibility: 'Private repository',
      stack: 'React · Node.js · PostgreSQL · Cognito · S3 · Terraform · Docker',
      description: 'An education and tutoring platform in active development, with learner and tutor workflows, role-based access, booking management, private learning-resource uploads and an AWS ECS Fargate deployment target.'
    },
    {
      name: 'RouteNG',
      url: 'https://github.com/kefras/RouteNG',
      visibility: 'Public',
      stack: 'Node.js · Express 5 · PostgreSQL 17 · Docker',
      description: 'A Nigerian full-stack carpooling MVP with ride discovery, driver and passenger workflows, booking controls, transactional seat inventory, integration tests and optional Paystack payment flows.'
    },
    {
      name: 'Kubernetes Scalable App',
      url: 'https://github.com/kefras/kubernetes-scalable-app',
      visibility: 'Public',
      stack: 'Kubernetes · Minikube · K3s · Docker',
      description: 'A declarative Kubernetes deployment blueprint using replicated workloads, self-healing deployments, service-based traffic exposure and resource requests and limits.'
    },
    {
      name: 'Dockerised App Deployment',
      url: 'https://github.com/kefras/dockerized-app-deploy-v2',
      visibility: 'Public',
      stack: 'Docker · Nginx Alpine · AWS EC2 · Ubuntu',
      description: 'A deployment exercise that containerises a static website with Nginx Alpine and runs it on an Ubuntu-based AWS EC2 host, including practical port-conflict troubleshooting.'
    }
  ];
}

function renderProjectRows(projects) {
  return projects.map(project => {
    const title =
      `[${escapeMarkdownTable(project.name)}](${project.url})`;

    const visibility =
      project.visibility === 'Private repository'
        ? ' · 🔒 Private'
        : '';

    return `| **${title}**${visibility} | ${escapeMarkdownTable(project.stack)} | ${escapeMarkdownTable(project.description)} |`;
  }).join('\n');
}

// --------------------------------------------------
// README GENERATOR
// --------------------------------------------------

function renderReadme(config, stats) {
  const theme = config.theme || {};

  const accent = String(theme.accent || '38BDF8')
    .replace(/[^a-zA-Z0-9]/g, '');

  const greeting = escapeHtml(
    config.greeting || "Hi, I'm Kefas"
  );

  const role = escapeHtml(
    config.role || 'Cloud & DevOps Engineer | Computer Science Student'
  );

  const social = (config.socialLinks || [])
    .map(socialBadge)
    .join('\n');

  const customBadges = (config.customBadges || [])
    .map(badge => {
      const label = escapeHtml(badge.label || 'Profile badge');
      const url = escapeHtml(badge.url || '');

      return `<img src="${url}" alt="${label}" height="28" />`;
    })
    .join('\n');

  const techIcons = (config.techStack || []).join(',');
  const projectRows = renderProjectRows(getFeaturedProjects());
  const languageRows = renderLanguageRows(stats.topLanguages);

  const profileUrl =
    `https://github.com/${encodeURIComponent(stats.username)}`;

  return `<!-- AUTO-GENERATED FILE: Edit scripts/generate-readme.js and profile.config.json, not this file. -->

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:0B0F10,50:123B50,100:${accent}&height=230&section=header&text=${encodeURIComponent(config.name)}&fontSize=42&fontColor=ffffff&fontAlignY=38&desc=Cloud%20%26%20DevOps%20Engineering%20%7C%20Building%20Reliable%20Systems&descSize=13&descAlignY=58&animation=fadeIn" width="100%" alt="${escapeHtml(config.name)} profile banner" />

# ${greeting}

### ${role}

**Designing, automating and deploying reliable cloud infrastructure and modern software solutions.**

${social}

${customBadges}

</div>

---

## 👨‍💻 About Me

${escapeHtml(config.bio || 'I build reliable cloud infrastructure and modern software solutions.')}

- 🌍 **Location:** ${escapeHtml(config.about?.location || 'Abuja, Nigeria')}
- 🎓 **Education:** ${escapeHtml(config.about?.education || 'BSc Computer Science')}
- ☁️ **Focus:** AWS, cloud architecture, Infrastructure as Code, containers and CI/CD
- 🔭 **Currently:** ${escapeHtml(config.about?.currently || 'Building cloud and DevOps projects')}
- 📚 **Learning:** ${escapeHtml(config.about?.learning || 'Kubernetes, Terraform and cloud security')}
- 🤝 **Open to:** Cloud/DevOps internships, junior engineering roles and practical collaborations

## 🧭 Engineering Focus

| Area | Tools and technologies |
|---|---|
| Cloud platforms | AWS · Google Cloud |
| Cloud infrastructure | VPC · EC2 · S3 · RDS · ECS · CloudFront · Route 53 |
| Infrastructure as Code | Terraform |
| Containers and orchestration | Docker · Kubernetes |
| CI/CD and automation | GitHub Actions · Linux · Bash |
| Programming | Python · JavaScript · TypeScript |
| Application development | React · Node.js |
| Data and version control | PostgreSQL · Git · GitHub |

## 🚀 Featured Projects

Projects spanning cloud infrastructure, platform development, containerisation and orchestration. Repository visibility is identified beside each project.

| Project | Technology | What it demonstrates |
|---|---|---|
${projectRows}

## 📊 GitHub Snapshot

<div align="center">

| ⭐ Stars | 📦 Repositories | 🧾 Commits* | 🔀 Pull requests* | 🐞 Issues* |
|:---:|:---:|:---:|:---:|:---:|
| **${stats.totalStars}** | **${stats.totalRepos}** | **${stats.totalCommits}** | **${stats.totalPRs}** | **${stats.totalIssues}** |

</div>

<sub>*Commit, pull request and issue totals are returned by GitHub's public search API and may not represent private activity.</sub>

## 💻 Most Used Languages

| Language | Relative usage | Share |
|---|---|---:|
${languageRows}

## 🧰 Technology Stack

<div align="center">

<img src="https://skillicons.dev/icons?i=${encodeURIComponent(techIcons)}&theme=dark" alt="Technology stack: cloud, DevOps and software engineering" />

</div>

## 📈 Contribution Activity

<div align="center">

<img src="https://github-readme-activity-graph.vercel.app/graph?username=${encodeURIComponent(stats.username)}&bg_color=0B0F10&color=${accent}&line=${accent}&point=FFFFFF&area=true&hide_border=true" width="100%" alt="GitHub contribution activity graph" />

</div>

---

## 🤝 Let's Connect

I'm interested in cloud engineering, DevOps automation, infrastructure reliability, open-source collaboration and building useful technology.

<div align="center">

**BUILD · AUTOMATE · DEPLOY · IMPROVE**

[Visit my GitHub profile](${profileUrl}) · [Portfolio](https://kefas.live) · [Website](https://franciskefas.cv)

<sub>Thanks for visiting.</sub>

</div>
`;
}

// --------------------------------------------------
// MAIN
// --------------------------------------------------

async function main() {
  try {
    console.log('Loading profile configuration...');
    const config = await loadConfig();

    console.log('Fetching GitHub profile statistics...');
    const stats = await getStats(config);

    console.log('Rendering profile README...');
    const readme = renderReadme(config, stats);

    await fs.writeFile(readmePath, readme, 'utf8');

    console.log('----------------------------------------');
    console.log('README.md generated successfully.');
    console.log(`GitHub user: ${stats.username}`);
    console.log(`Repositories: ${stats.totalRepos}`);
    console.log(`Total stars: ${stats.totalStars}`);
    console.log(`Featured projects: ${getFeaturedProjects().length}`);
    console.log('----------------------------------------');
  } catch (error) {
    console.error('README generation failed:', error.message);
    process.exitCode = 1;
  }
}

main();
