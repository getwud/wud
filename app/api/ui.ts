import fs from 'fs';
import path from 'path';
import express, { Request, Response, Router } from 'express';
import { getServerConfiguration } from '../configuration';

const indexHtmlPath = path.join(__dirname, '..', '..', 'ui', 'index.html');

function serveIndex(res: Response): void {
    const basePath = getServerConfiguration().basepath;
    const baseHref = basePath.endsWith('/') ? basePath : `${basePath}/`;
    const html = fs.readFileSync(indexHtmlPath, 'utf-8');
    const injected = html.replace(
        '<head>',
        `<head><base href="${baseHref}"><script>window.__WUD_BASE_PATH__='${baseHref}';</script>`,
    );
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Cache-Control', 'no-store');
    res.send(injected);
}

/**
 * Init the UI router.
 */
export function init(): Router {
    const router = express.Router();
    const uiDir = path.join(__dirname, '..', '..', 'ui');
    router.use(express.static(uiDir, { index: false }));
    router.use('/{*splat}/assets', express.static(path.join(uiDir, 'assets')));
    router.use('/{*splat}/js', express.static(path.join(uiDir, 'js')));
    router.use('/{*splat}/css', express.static(path.join(uiDir, 'css')));
    router.use('/{*splat}/img', express.static(path.join(uiDir, 'img')));
    router.use('/{*splat}/fonts', express.static(path.join(uiDir, 'fonts')));

    // Redirect all 404 to index.html (for vue history mode)
    router.get('/{*splat}', (_req: Request, res: Response) => {
        serveIndex(res);
    });
    return router;
}
