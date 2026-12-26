import { ContainerImage } from '../../../model/container';
import { httpRequest } from '../../../http/client';
import Gcr from './Gcr';
import { testRegistryProvider } from '../RegistryTestHelper';

jest.mock('../../../http/client', () => {
    const actual = jest.requireActual('../../../http/client');
    return {
        ...actual,
        httpRequest: jest.fn().mockImplementation(() => ({
            data: { token: 'xxxxx' },
        })),
    };
});

const validConfig = {
    clientemail: 'accesskeyid',
    privatekey: 'secretaccesskey',
};

const gcr = new Gcr();
gcr.configuration = validConfig;

test('validatedConfiguration should throw error when configuration is missing', async () => {
    expect(() => {
        gcr.validateConfiguration({});
    }).toThrow('"clientemail" is required');
});

test('authenticate should call ecr auth endpoint', async () => {
    await expect(
        gcr.authenticate({} as ContainerImage, {
            url: 'https://gcr.io/v2/',
            headers: {},
        }),
    ).resolves.toEqual({
        url: 'https://gcr.io/v2/',
        headers: {
            Authorization: 'Bearer xxxxx',
        },
    });
    expect(httpRequest).toHaveBeenCalledWith(
        expect.objectContaining({
            headers: expect.objectContaining({
                'User-Agent': expect.stringMatching(/^wud\/.+/),
            }),
        }),
    );
});

test('authenticate should return requestOptions when clientemail is empty', async () => {
    const anonymousGcr = new Gcr();
    anonymousGcr.configuration = {};
    await expect(
        anonymousGcr.authenticate({} as ContainerImage, { headers: {} }),
    ).resolves.toEqual({ headers: {} });
});

testRegistryProvider(Gcr, validConfig, {
    matchingUrls: ['gcr.io', 'us.gcr.io', 'eu.gcr.io', 'asia.gcr.io'],
    nonMatchingUrls: [
        'grr.io',
        'evilgcr.io',
        'evil-gcr.io',
        'gcrXio',
        '.gcr.io',
    ],
    sampleImage: {
        input: {
            name: 'test/image',
            registry: {
                url: 'eu.gcr.io/test/image',
            },
        },
        expected: {
            name: 'test/image',
            registry: {
                url: 'https://eu.gcr.io/test/image/v2',
            },
        },
    },
    maskConfig: {
        input: validConfig,
        expected: {
            clientemail: 'accesskeyid',
            privatekey: 's*************y',
        },
    },
    authPullConfig: {
        input: validConfig,
        expected: {
            username: 'accesskeyid',
            password: 'secretaccesskey',
        },
    },
});
