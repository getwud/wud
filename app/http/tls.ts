import fs from 'fs';

export interface TlsCertificateFiles {
    cafile?: string;
    certfile?: string;
    keyfile?: string;
}

export interface TlsCertificates {
    ca?: Buffer | string;
    cert?: Buffer | string;
    key?: Buffer | string;
}

/**
 * Synchronously read configured TLS certificate files (`cafile`, `certfile`, `keyfile`).
 * Only keys corresponding to truthy file paths are included in the returned object.
 */
export function readTlsCertificates(
    files: TlsCertificateFiles,
    readFile: (filePath: string) => Buffer | string = (filePath) =>
        fs.readFileSync(filePath),
): TlsCertificates {
    const tls: TlsCertificates = {};
    if (files.cafile) {
        tls.ca = readFile(files.cafile);
    }
    if (files.certfile) {
        tls.cert = readFile(files.certfile);
    }
    if (files.keyfile) {
        tls.key = readFile(files.keyfile);
    }
    return tls;
}
