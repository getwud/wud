// @ts-check
// `@type` JSDoc annotations allow editor autocompletion and type checking
// (when paired with `@ts-check`).
// There are various equivalent ways to declare your Docusaurus config.
// See: https://docusaurus.io/docs/api/docusaurus-config

import { themes as prismThemes } from 'prism-react-renderer';

// This runs in Node.js - Don't use client-side code here (browser APIs, JSX...)

/** @type {import('@docusaurus/types').Config} */
const config = {
  title: 'WUD',
  tagline: "What's up Docker? Keep your containers up-to-date!",
  favicon: 'img/favicon.ico',

  // SVG favicon for modern browsers (preferred over ICO)
  headTags: [
    {
      tagName: 'link',
      attributes: {
        rel: 'icon',
        type: 'image/svg+xml',
        href: '/wud/img/wud-logo.svg',
      },
    },
  ],

  // Future flags, see https://docusaurus.io/docs/api/docusaurus-config#future
  future: {
    v4: true, // Improve compatibility with the upcoming Docusaurus v4
  },

  // Set the production url of your site here
  url: 'https://getwud.app',
  // Set the /<baseUrl>/ pathname under which your site is served
  baseUrl: '/',

  // GitHub pages deployment config.
  organizationName: 'getwud',
  projectName: 'wud',

  onBrokenLinks: 'warn',

  // Even if you don't use internationalization, you can use this field to set
  // useful metadata like html lang. For example, if your site is Chinese, you
  // may want to replace "en" with "zh-Hans".
  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  presets: [
    [
      'classic',
      /** @type {import('@docusaurus/preset-classic').Options} */
      ({
        docs: {
          sidebarPath: './sidebars.ts',
          docItemComponent: '@theme/ApiItem',
          editUrl: 'https://github.com/getwud/wud/tree/main/website/',
          versions: {
            current: {
              label: 'Next 🚧',
            },
          },
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      }),
    ],
  ],

  markdown: {
    mermaid: true,
  },

  plugins: [
    [
      'docusaurus-plugin-openapi-docs',
      {
        id: 'openapi',
        docsPluginId: 'classic',
        config: {
          wud: {
            specPath: '../app/api/openapi.yaml',
            outputDir: 'docs/api/reference',
            downloadUrl: '/openapi.yaml',
            sidebarOptions: {
              groupPathsBy: 'tag',
              categoryLinkSource: 'tag',
            },
          },
        },
      },
    ],
    require.resolve('./plugins/llms-txt-plugin.js'),
    function (context, options) {
      return {
        name: 'custom-webpack-plugin',
        configureWebpack(config, isServer, utils) {
          return {
            resolve: {
              alias: {
                'react-redux': require.resolve('react-redux'),
              },
            },
          };
        },
      };
    },
  ],

  themes: [
    'docusaurus-theme-openapi-docs',
    '@docusaurus/theme-mermaid',
    [
      require.resolve('@easyops-cn/docusaurus-search-local'),
      /** @type {import("@easyops-cn/docusaurus-search-local").PluginOptions} */
      ({
        hashed: true,
        language: ['en'],
        docsRouteBasePath: '/docs',
        indexDocs: true,
        indexBlog: false,
        indexPages: true,
        highlightSearchTermsOnTargetPage: true,
      }),
    ],
  ],

  themeConfig:
    /** @type {import('@docusaurus/preset-classic').ThemeConfig} */
    ({
      image: 'img/wud-logo-512.png',
      mermaid: {
        theme: { light: 'neutral', dark: 'dark' },
      },
      colorMode: {
        defaultMode: 'dark',
        disableSwitch: false,
        respectPrefersColorScheme: false,
      },
      navbar: {
        title: 'WUD',
        logo: {
          alt: 'WUD Logo',
          src: 'img/wud-logo.svg',
        },
        items: [
          {
            type: 'docSidebar',
            sidebarId: 'docsSidebar',
            position: 'left',
            label: 'Getting Started',
          },
          {
            type: 'docSidebar',
            sidebarId: 'watchersSidebar',
            position: 'left',
            label: 'Watchers',
          },
          {
            type: 'docSidebar',
            sidebarId: 'registriesSidebar',
            position: 'left',
            label: 'Registries',
          },
          {
            type: 'docSidebar',
            sidebarId: 'triggersSidebar',
            position: 'left',
            label: 'Triggers',
          },
          {
            type: 'docSidebar',
            sidebarId: 'adminSidebar',
            position: 'left',
            label: 'Administration',
          },
          {
            type: 'docSidebar',
            sidebarId: 'apiSidebar',
            position: 'left',
            label: 'API',
          },
          {
            to: '/demo',
            label: 'Live Demo',
            position: 'left',
          },
          {
            type: 'docsVersionDropdown',
            position: 'right',
            dropdownActiveClassDisabled: true,
          },
          {
            to: '/docs/changelog',
            label: 'Changelog',
            position: 'right',
          },
          {
            href: 'https://github.com/getwud/wud',
            position: 'right',
            className: 'header-github-link',
            'aria-label': 'GitHub repository',
          },
        ],
      },
      footer: {
        style: 'dark',
        links: [
          {
            title: 'Documentation',
            items: [
              {
                label: 'Getting Started',
                to: '/docs/quickstart',
              },
              {
                label: 'Live Demo',
                to: '/demo',
              },
              {
                label: 'API Reference',
                to: '/docs/api/reference/wud-rest-api',
              },
            ],
          },
          {
            title: 'Community',
            items: [
              {
                label: 'GitHub',
                href: 'https://github.com/getwud/wud',
              },
              {
                label: '💖 Sponsor',
                href: 'https://github.com/sponsors/fmartinou',
              },
              {
                label: 'Discussions',
                href: 'https://github.com/getwud/wud/discussions',
              },
            ],
          },
          {
            title: 'More',
            items: [
              {
                label: 'Changelog',
                to: '/docs/changelog',
              },
              {
                label: 'Docker Hub',
                href: 'https://hub.docker.com/r/getwud/wud',
              },
            ],
          },
        ],
        copyright: `Copyright © ${new Date().getFullYear()} WUD - What's up Docker.`,
      },
      prism: {
        theme: prismThemes.github,
        darkTheme: prismThemes.dracula,
        additionalLanguages: [
          'bash',
          'docker',
          'yaml',
          'json',
          'powershell',
          'ini',
          'promql',
          'diff',
          'markdown',
        ],
      },
    }),
};

export default config;

