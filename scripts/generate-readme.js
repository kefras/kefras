
#!/usr/bin/env node

const fs = require('fs/promises');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const configPath = path.join(rootDir, 'profile.config.json');
const readmePath = path.join(rootDir, 'README.md');
const githubApi = 'https://api.github.com';

// --------------------------------------------------
// CONFIGURATION
// --------------------------------------------------

async function loadConfig() {
  const data = await fs.readFile(configPath, 'utf8');
  return JSON.parse(data);
}

// --------------------------------------------------
// GITHUB API
// --------------------------------------------------

function getHeaders(token, extra = {}) {
  const headers = {
    'User-Agent': 'profile-readme-generator',
    Accept: 'application/vnd.github+json',
    ...extra
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
}

async function requestJson(url, token, extraHeaders = {}) {
  const response = await fetch(url, {
    headers: getHeaders(token, extraHeaders)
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

    if (data.length < 100) break;

    page++;
  }

  return results;
}

// --------------------------------------------------
// GITHUB STATISTICS
// --------------------------------------------------

async function getStats(config) {
  const token = process.env.GITHUB_TOKEN;
  const username = process.env.GITHUB_USERNAME || config.username;

  if (!username) {
    throw new Error('GitHub username is missing from profile.config.json');
  }

  const excludeForks = Boolean(config.settings?.excludeForks);

  const [repos, pullRequests, issues, commits] = await Promise.all([
    paginate(
      `/users/${username}/repos?type=owner&sort=updated`,
      token
    ),

    safeRequestJson(
      `${githubApi}/search/issues?q=author:${username}+type:pr+is:public&per_page=1`,
      token
    ),

    safeRequestJson(
      `${githubApi}/search/issues?q=author:${username}+type:issue+is:public&per_page=1`,
      token
    ),

    safeRequestJson(
      `${githubApi}/search/commits?q=author:${username}&per_page=1`,
      token,
      {
        Accept: 'application/vnd.github+json'
      }
    )
  ]);

  const ownedRepos = repos.filter(
    repo => !excludeForks || !repo.fork
  );

  const totalStars = ownedRepos.reduce(
    (sum, repo) => sum + repo.stargazers_count,
    0
  );

  const languageTotals = {};

  for (const repo of ownedRepos) {
    const languages = await safeRequestJson(
      repo.languages_url,
      token
    );

    if (!languages || typeof languages !== 'object') {
      continue;
    }

    for (const [language, bytes] of Object.entries(languages)) {
      languageTotals[language] =
        (languageTotals[language] || 0) + bytes;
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

function progressBar(percent) {
  const width = 20;

  const filled = Math.max(
    0,
    Math.min(width, Math.round((percent / 100) * width))
  );

  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

function socialBadge(link) {
  const label = escapeHtml(link.label || 'Link');
  const url = escapeHtml(link.url || '#');

  const badgeLabel = encodeURIComponent(link.label || 'Link');
  const icon = encodeURIComponent(link.icon || 'github');

  const color = String(link.color || '0B0F10')
    .replace(/[^a-zA-Z0-9]/g, '');

  return `<a href="${url}" target="_blank" rel="noopener noreferrer"><img alt="${label}" src="https://img.shields.io/badge/${badgeLabel}-${color}?style=for-the-badge&logo=${icon}&logoColor=white" /></a>`;
}

// --------------------------------------------------
// FEATURED PROJECTS
// --------------------------------------------------

function getFeaturedProjects() {
  return [
    {
      name: 'Cloud Architect Portfolio',
      stack: 'AWS · S3 · CloudFront · Route 53 · ACM',
      description:
        'Cloud-hosted portfolio demonstrating infrastructure deployment, DNS configuration, HTTPS and secure content delivery.'
    },
    {
      name: 'SIWES Cloud Infrastructure',
      stack: 'Terraform · AWS VPC · ECS Fargate · ALB · RDS',
      description:
        'Cloud infrastructure project covering networking, managed databases and containerised application deployment.'
    },
    {
      name: 'AWS Observability & Security',
      stack: 'AWS · CloudWatch · KMS · SNS · Secrets Manager',
      description:
        'Practical exploration of cloud monitoring, encryption, alerting and secrets management.'
    },
    {
      name: 'Kubernetes Application Deployment',
      stack: 'Kubernetes · Docker · Linux',
      description:
        'Hands-on container orchestration and application deployment using Kubernetes.'
    },
    {
      name: 'Dockerised Application Deployment',
      stack: 'Docker · Linux · CI/CD',
      description:
        'Containerisation workflows focused on consistent application environments and deployment.'
    },
    {
      name: 'RouteNG — Carpooling Application',
      stack: 'JavaScript · Node.js · PostgreSQL',
      description:
        'A transportation platform concept designed to connect commuters through carpooling.'
    }
  ];
}

// --------------------------------------------------
// README GENERATOR
// --------------------------------------------------

function renderReadme(config, stats) {
  const theme = config.theme || {};

  const accent = theme.accent || '38BDF8';

  const social = (config.socialLinks || [])
    .map(socialBadge)
    .join('\n    ');

  const customBadges = (config.customBadges || [])
    .map(badge =>
      `<img alt="${escapeHtml(badge.label)}" src="${escapeHtml(badge.url)}" />`
    )
    .join('\n    ');

  const languageRows = stats.topLanguages
    .map(lang =>
      `| ${escapeHtml(lang.name)} | ${progressBar(lang.percent)} | ${lang.percent.toFixed(1)}% |`
    )
    .join('\n');

  const techIcons = (config.techStack || []).join(',');

  const projects = getFeaturedProjects();

  const projectRows = projects
    .map((project, index) =>
      `| **${String(index + 1).padStart(2, '0')}. ${project.name}** | ${project.stack} | ${project.description} |`
    )
    .join('\n');

  return `<!-- AUTO-GENERATED: Run node scripts/generate-readme.js -->

<div align="center">

  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:0B0F10,50:123B50,100:${accent}&height=230&section=header&text=${encodeURIComponent(config.name)}&fontSize=42&fontColor=ffffff&fontAlignY=38&desc=Cloud%20%26%20DevOps%20Engineering%20%7C%20Building%20Reliable%20Systems&descSize=13&descAlignY=58&animation=fadeIn" width="100%" alt="${escapeHtml(config.name)} profile banner" />

  <h1>${escapeHtml(config.greeting)}</h1>

  <p>
    <strong>${escapeHtml(config.role)}</strong>
  </p>

  <p>
    Designing, automating and deploying reliable cloud infrastructure<br/>
    and modern software solutions.
  </p>

  <p>
    ${social}
  </p>

  <p>
    ${customBadges}
  </p>

</div>

---

## 👨‍💻 About Me

${escapeHtml(config.bio)}

- 🌍 **Location:** ${escapeHtml(config.about?.location || 'Abuja, Nigeria')}
- 🎓 **Education:** ${escapeHtml(config.about?.education || 'BSc Computer Science')}
- ☁️ **Engineering Focus:** Cloud infrastructure, DevOps and automation
- 🔭 **Currently:** ${escapeHtml(config.about?.currently || 'Building cloud and DevOps projects')}
- 📚 **Learning:** ${escapeHtml(config.about?.learning || 'Kubernetes, Terraform and cloud security')}
- 🤝 **Open to:** Cloud/DevOps internships, engineering opportunities and collaboration

---

## ☁️ Technical Expertise

| Domain | Technologies |
|---|---|
| Cloud Platforms | AWS, Google Cloud |
| Cloud Networking | VPC, DNS, Load Balancing |
| Infrastructure as Code | Terraform |
| Containers & Orchestration | Docker, Kubernetes |
| CI/CD & Automation | GitHub Actions |
| Cloud Services | EC2, S3, RDS, ECS, CloudFront |
| Operating Systems | Linux |
| Programming | Python, JavaScript, TypeScript |
| Application Development | React, Node.js |
| Databases | PostgreSQL |
| Version Control | Git, GitHub |

---

## 🚀 Featured Projects

A selection of practical projects across cloud infrastructure, automation, containerisation and application development.

| Project | Technology | Overview |
|---|---|---|
${projectRows}

---

## 📊 GitHub Statistics

<div align="center">

| Metric | Value |
|:---|:---:|
| ⭐ Total Stars | **${stats.totalStars}** |
| 📦 Public Repositories | **${stats.totalRepos}** |
| 🧾 Commits | **${stats.totalCommits}** |
| 🔀 Pull Requests | **${stats.totalPRs}** |
| 🐞 Issues | **${stats.totalIssues}** |

</div>

---

## 💻 Most Used Languages

| Language | Distribution | Share |
|:---|:---|---:|
${languageRows || '| Not available | N/A | 0.0% |'}

---

## 🧰 Technology Stack

<div align="center">

  <img src="https://skillicons.dev/icons?i=${techIcons}&theme=dark" width="100%" alt="Cloud, DevOps and software technology stack" />

</div>

---

## 🏆 GitHub Achievements

<div align="center">

  <img src="https://github-profile-trophy.vercel.app/?username=${stats.username}&theme=onestar&row=1&column=6&margin-w=10&no-frame=true" width="100%" alt="GitHub achievements" />

</div>

---

## 📈 Contribution Activity

<div align="center">

  <img src="https://github-readme-activity-graph.vercel.app/graph?username=${stats.username}&bg_color=0B0F10&color=${accent}&line=${accent}&point=FFFFFF&area=true&hide_border=true" width="100%" alt="GitHub contribution activity" />

</div>

---

## 🤝 Let's Connect

I'm interested in Cloud Engineering, DevOps automation, open-source collaboration and building reliable technology solutions.

<div align="center">

  **BUILD · AUTOMATE · DEPLOY · IMPROVE**

  <sub>Thanks for visiting my GitHub profile.</sub>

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

    console.log('Fetching GitHub statistics...');

    const stats = await getStats(config);

    console.log('Generating professional README...');

    const readme = renderReadme(config, stats);

    await fs.writeFile(readmePath, readme, 'utf8');

    console.log('------------------------------------');
    console.log('README.md generated successfully.');
    console.log(`GitHub user: ${stats.username}`);
    console.log(`Repositories: ${stats.totalRepos}`);
    console.log(`Total stars: ${stats.totalStars}`);
    console.log('------------------------------------');
  } catch (error) {
    console.error('README generation failed:', error.message);
    process.exit(1);
  }
}

main();
