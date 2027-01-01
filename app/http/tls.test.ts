import fs from 'fs';
import os from 'os';
import path from 'path';
import { readTlsCertificates } from './tls';

describe('readTlsCertificates', () => {
    test('returns an empty object when no TLS files are configured', () => {
        const readFile = jest.fn();
        expect(readTlsCertificates({}, readFile)).toEqual({});
        expect(
            readTlsCertificates(
                { cafile: '', certfile: '', keyfile: '' },
                readFile,
            ),
        ).toEqual({});
        expect(readFile).not.toHaveBeenCalled();
    });

    test('reads only the configured TLS files using a custom reader', () => {
        const readFile = jest.fn((filePath: string) =>
            Buffer.from(`pem:${filePath}`),
        );

        expect(
            readTlsCertificates(
                {
                    cafile: '/certs/ca.pem',
                    certfile: '/certs/cert.pem',
                    keyfile: '/certs/key.pem',
                },
                readFile,
            ),
        ).toEqual({
            ca: Buffer.from('pem:/certs/ca.pem'),
            cert: Buffer.from('pem:/certs/cert.pem'),
            key: Buffer.from('pem:/certs/key.pem'),
        });
        expect(readFile).toHaveBeenCalledTimes(3);

        readFile.mockClear();
        const partial = readTlsCertificates(
            { cafile: '/certs/ca.pem' },
            readFile,
        );
        expect(partial).toEqual({ ca: Buffer.from('pem:/certs/ca.pem') });
        expect(partial).not.toHaveProperty('cert');
        expect(partial).not.toHaveProperty('key');
        expect(readFile).toHaveBeenCalledTimes(1);
    });

    test('reads files from disk using default fs.readFileSync and propagates missing file errors', () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wud-tls-'));
        const caPath = path.join(tempDir, 'ca.pem');
        const certPath = path.join(tempDir, 'cert.pem');
        const keyPath = path.join(tempDir, 'key.pem');
        fs.writeFileSync(caPath, 'CA-DATA');
        fs.writeFileSync(certPath, 'CERT-DATA');
        fs.writeFileSync(keyPath, 'KEY-DATA');

        try {
            expect(
                readTlsCertificates({
                    cafile: caPath,
                    certfile: certPath,
                    keyfile: keyPath,
                }),
            ).toEqual({
                ca: Buffer.from('CA-DATA'),
                cert: Buffer.from('CERT-DATA'),
                key: Buffer.from('KEY-DATA'),
            });
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }

        expect(() =>
            readTlsCertificates({ cafile: '/non-existent/wud-ca.pem' }),
        ).toThrow();
    });
});
