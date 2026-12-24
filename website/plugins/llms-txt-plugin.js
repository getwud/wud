// @ts-check
const fs = require('fs');
const path = require('path');

const SITE_URL = 'https://getwud.app';

/**
 * Recursively collect markdown files from a directory, sorted deterministically.
 * @param {string} dir
 * @param {string} baseDir
 * @returns {string[]}
 */
function collectMarkdownFiles(dir, baseDir) {
  /** @type {string[]} */
  const results = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      // Exclude noisy changelog archives, auto-generated OpenAPI MDX pages, and assets
      if (
        relPath === 'changelog' ||
        relPath === 'api/reference' ||
        relPath === 'assets'
      ) {
        continue;
      }
      results.push(...collectMarkdownFiles(fullPath, baseDir));
    } else if (entry.isFile() && /\.(md|mdx)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Extract frontmatter title (if any) and body without frontmatter.
 * @param {string} content
 * @returns {{ title: string | null, body: string }}
 */
function stripFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { title: null, body: content };
  }
  const fm = match[1];
  const titleMatch = fm.match(/^title:\s*["']?(.+?)["']?\s*$/m);
  return {
    title: titleMatch ? titleMatch[1].trim() : null,
    body: content.slice(match[0].length),
  };
}

/**
 * Convert JSX/MDX components used in WUD docs into clean Markdown.
 * @param {string} markdown
 * @returns {string}
 */
function cleanMdx(markdown) {
  let out = markdown;

  // Remove ESM import statements
  out = out.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '');

  // Extract description from <DocHero ... description="..." />
  out = out.replace(/<DocHero\b([\s\S]*?)\/>/g, (_match, attrs) => {
    const descMatch = attrs.match(/description=(?:"([^"]*)"|'([^']*)')/);
    const desc = descMatch ? descMatch[1] || descMatch[2] : '';
    return desc ? `> ${desc}\n` : '';
  });

  // Convert <ConfigOption ...>description</ConfigOption> to clean bullet items
  out = out.replace(
    /<ConfigOption\b([\s\S]*?)>([\s\S]*?)<\/ConfigOption>/g,
    (_match, attrs, inner) => {
      const getAttr = (name) => {
        const m = attrs.match(
          new RegExp(`${name}=(?:\\{([^}]*)\\}|"([^"]*)"|'([^']*)')`),
        );
        if (!m) return null;
        return (m[1] ?? m[2] ?? m[3] ?? '').trim();
      };

      const name = getAttr('name') || 'OPTION';
      const type = getAttr('type');
      const required = getAttr('required');
      const defaultValue = getAttr('defaultValue');
      const supported = getAttr('supported');

      const meta = [];
      if (type) meta.push(`type: ${type}`);
      if (required === 'true') meta.push('required');
      else if (required === 'false') meta.push('optional');
      if (defaultValue) meta.push(`default: \`${defaultValue}\``);
      if (supported) meta.push(`supported: ${supported}`);

      const desc = inner.trim().replace(/\s+/g, ' ');
      const metaStr = meta.length > 0 ? ` (${meta.join(', ')})` : '';
      return `- \`${name}\`${metaStr}${desc ? `: ${desc}` : ''}\n`;
    },
  );

  // Strip wrapper tags <ConfigList>, <Tabs>, </Tabs>, </TabItem>
  out = out.replace(/<\/?(?:ConfigList|Tabs)\b[^>]*>/g, '');
  out = out.replace(
    /<TabItem\b[^>]*label=(?:"([^"]*)"|'([^']*)')[^>]*>/g,
    (_m, d1, d2) => `\n#### ${d1 || d2}\n`,
  );
  out = out.replace(/<\/TabItem>/g, '');

  // Remove HTML comments
  out = out.replace(/<!--[\s\S]*?-->/g, '');

  // Collapse excessive blank lines
  out = out.replace(/\n{3,}/g, '\n\n');

  return out.trim();
}

/**
 * Convert a relative doc file path into its public URL on getwud.app.
 * @param {string} relPath
 * @returns {string}
 */
function docPathToUrl(relPath) {
  let slug = relPath.replace(/\.(md|mdx)$/, '');
  if (slug === 'README') {
    return `${SITE_URL}/docs/`;
  }
  slug = slug.replace(/\/README$/, '');
  return `${SITE_URL}/docs/${slug}`;
}

/**
 * Build the curated llms.txt index following https://llmstxt.org/.
 * @returns {string}
 */
function buildLlmsTxt() {
  return `# WUD (What's Up Docker?)

> WUD is a self-hosted container update watcher and orchestrator for Docker, Docker Swarm, Kubernetes, and HashiCorp Nomad. WUD v9 features mandatory RBAC authentication (\`admin\` / \`rw\` / \`ro\`), scoped Personal API Tokens (\`wud_...\`), SQLite persistence, SemVer cool-down delays, 20+ container registries, 30+ notification and auto-update triggers, and a zero-state one-shot headless CLI mode (\`WUD_RUN_MODE=oneshot\`).

## Core Documentation

- [Introduction](${SITE_URL}/docs/): Overview of WUD architecture, watchers, registries, and triggers.
- [Quick Start](${SITE_URL}/docs/quickstart): Deploy WUD v9 with Docker Compose, mandatory admin bootstrap (\`WUD_AUTH_ADMIN_*\`), and \`/store\` persistence.
- [Configuration Hub](${SITE_URL}/docs/configuration): Environment variable conventions, \`__FILE\` secrets, and configuration structure.
- [AI & Automation Guide](${SITE_URL}/docs/configuration/ai): Using \`llms.txt\`, the official Agent Skill (\`skills/wud/SKILL.md\`), and enriching update notifications with LLMs via HTTP webhooks.
- [FAQ](${SITE_URL}/docs/faq): Common questions and troubleshooting tips.

## Watchers & Workload Customization

- [Docker Watcher](${SITE_URL}/docs/configuration/watchers): Local and remote Docker daemon watching, cron scheduling, and global options.
- [Docker Swarm Watcher](${SITE_URL}/docs/configuration/watchers/swarm): Monitor Docker Swarm services.
- [Kubernetes Watcher](${SITE_URL}/docs/configuration/watchers/kubernetes): Monitor Kubernetes workloads with \`getwud.app/*\` annotations.
- [Nomad Watcher](${SITE_URL}/docs/configuration/watchers/nomad): Monitor HashiCorp Nomad jobs.
- [Workload Labels & Annotations](${SITE_URL}/docs/configuration/watchers/labels): Per-container \`wud.*\` labels (\`wud.tag.include\`, \`wud.tag.transform\`, \`wud.watch.digest\`, \`wud.watch.delay.{patch,minor,major}\`, \`wud.link.changelog\`, \`wud.trigger.include/exclude\`).
- [Remote Daemons & Multi-Host TLS](${SITE_URL}/docs/configuration/watchers/remote-tls): Watch remote Docker hosts securely over TLS or socket proxies.
- [Digest & Rate Limits](${SITE_URL}/docs/configuration/watchers/digest-rate-limits): Managing digest tracking and registry rate limits.

## Registries

- [Registries Overview & Zero-Config](${SITE_URL}/docs/configuration/registries): Zero-config public registry lookups and authenticated registry setup.
- [Registry Webhooks](${SITE_URL}/docs/configuration/registries/webhooks): Push-based update checks via \`POST /api/registries/{name}/events\`.
- [Docker Hub](${SITE_URL}/docs/configuration/registries/hub): Configure Docker Hub credentials.
- [GitHub Container Registry (GHCR)](${SITE_URL}/docs/configuration/registries/ghcr): Configure GHCR authentication.
- [LinuxServer (LSCR)](${SITE_URL}/docs/configuration/registries/lscr): Configure LSCR lookups.
- [Custom / Self-Hosted Registries](${SITE_URL}/docs/configuration/registries/custom): Connect any OCI / Docker Registry v2 endpoint.

## Triggers

- [Triggers Overview & Common Options](${SITE_URL}/docs/configuration/triggers): Thresholds (\`all\`, \`major\`, \`minor\`, \`patch\`), batching, scheduling, and templates.
- [Docker Trigger](${SITE_URL}/docs/configuration/triggers/docker): Automatically recreate standalone Docker containers.
- [Docker Compose Trigger](${SITE_URL}/docs/configuration/triggers/docker-compose): Automatically update and recreate Compose stacks.
- [HTTP Webhooks](${SITE_URL}/docs/configuration/triggers/http): Dispatch authenticated JSON webhooks (ideal for n8n, Home Assistant, or LLM enrichment pipelines).
- [Home Assistant (MQTT)](${SITE_URL}/docs/configuration/triggers/homeassistant-mqtt): Native Home Assistant MQTT auto-discovery entities.
- [Discord](${SITE_URL}/docs/configuration/triggers/discord), [Slack](${SITE_URL}/docs/configuration/triggers/slack), [Telegram](${SITE_URL}/docs/configuration/triggers/telegram), [Ntfy](${SITE_URL}/docs/configuration/triggers/ntfy), [Apprise](${SITE_URL}/docs/configuration/triggers/apprise): Popular notification channels.

## Administration & Operations

- [Authentication & API Tokens](${SITE_URL}/docs/configuration/authentications): Mandatory auth, RBAC (\`admin\`, \`rw\`, \`ro\`), \`WUD_AUTH_ADMIN_*\` bootstrap, and Personal API Tokens (\`Authorization: Bearer wud_...\`).
- [OpenID Connect (OIDC)](${SITE_URL}/docs/configuration/authentications/oidc): SSO integration with Authentik, Authelia, Keycloak, and group-to-role mapping.
- [One-Shot Headless Mode (CLI)](${SITE_URL}/docs/configuration/oneshot): Run \`WUD_RUN_MODE=oneshot\` for CI/CD pipelines and agent config validation with JSON/NDJSON output.
- [Storage](${SITE_URL}/docs/configuration/storage): SQLite persistence at \`/store\`.
- [Server](${SITE_URL}/docs/configuration/server), [Logging](${SITE_URL}/docs/configuration/logs), [Timezone](${SITE_URL}/docs/configuration/timezone), [Prometheus Monitoring](${SITE_URL}/docs/monitoring): Runtime operations and observability.

## REST API & Machine-Readable Specs

- [OpenAPI 3.0.3 Spec (YAML)](${SITE_URL}/openapi.yaml): Downloadable OpenAPI specification for WUD's REST API.
- [Interactive API Reference](${SITE_URL}/docs/api/reference/wud-rest-api): Full REST API endpoint reference.
- Live WUD instances expose the OpenAPI spec unauthenticated at \`GET /api/openapi.yaml\` and \`GET /api/openapi.json\`.
- Authenticate protected API requests with a scoped Personal API Token: \`Authorization: Bearer wud_...\`.

## Full Documentation & Agent Skill

- [Full Concatenated Documentation](${SITE_URL}/llms-full.txt): Complete Markdown dump of WUD's documentation for LLM context windows.
- [Official WUD Agent Skill](https://github.com/getwud/wud/blob/main/skills/wud/SKILL.md): Portable Agent Skill (\`skills/wud/SKILL.md\`) for Claude Code, Cursor, Antigravity, and OpenHands.
`;
}

/**
 * Docusaurus plugin that generates `llms.txt` and `llms-full.txt` at build time.
 * @param {import('@docusaurus/types').LoadContext} context
 * @returns {import('@docusaurus/types').Plugin}
 */
module.exports = function llmsTxtPlugin(context) {
  return {
    name: 'wud-llms-txt-plugin',
    async postBuild({ outDir }) {
      const docsDir = path.join(context.siteDir, 'docs');
      const files = collectMarkdownFiles(docsDir, docsDir);

      // Put high-priority top-level docs first for better LLM context ordering
      const priorityOrder = [
        'README.md',
        'quickstart/README.md',
        'configuration/README.md',
        'configuration/watchers/labels.md',
        'configuration/authentications/README.md',
        'configuration/oneshot.md',
        'configuration/ai.md',
      ];

      files.sort((a, b) => {
        const relA = path.relative(docsDir, a).replace(/\\/g, '/');
        const relB = path.relative(docsDir, b).replace(/\\/g, '/');
        const idxA = priorityOrder.indexOf(relA);
        const idxB = priorityOrder.indexOf(relB);
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return relA.localeCompare(relB);
      });

      const sections = [
        `# WUD (What's Up Docker?) — Complete Documentation\n\nSource: ${SITE_URL}\nOpenAPI Spec: ${SITE_URL}/openapi.yaml\n`,
      ];

      for (const filePath of files) {
        const relPath = path.relative(docsDir, filePath).replace(/\\/g, '/');
        const raw = fs.readFileSync(filePath, 'utf8');
        const { title, body } = stripFrontmatter(raw);
        const cleaned = cleanMdx(body);
        if (!cleaned) {
          continue;
        }
        const url = docPathToUrl(relPath);
        const headingPrefix =
          title && !cleaned.startsWith('# ') ? `# ${title}\n\n` : '';
        sections.push(`---\nSource: ${url}\n---\n\n${headingPrefix}${cleaned}`);
      }

      const llmsTxt = buildLlmsTxt();
      const llmsFullTxt = `${sections.join('\n\n')}\n`;

      fs.writeFileSync(path.join(outDir, 'llms.txt'), llmsTxt, 'utf8');
      fs.writeFileSync(path.join(outDir, 'llms-full.txt'), llmsFullTxt, 'utf8');
    },
  };
};
