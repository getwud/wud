import { ComponentConfiguration } from '../../../registry/Component';
import Trueforge from './Trueforge';
import { testRegistryProvider } from '../RegistryTestHelper';

const validConfig = {
    username: 'user',
    token: 'token',
};

const trueforge = new Trueforge();
trueforge.configuration = validConfig;

test('validatedConfiguration should throw error when configuration is missing', async () => {
    expect(() => {
        trueforge.validateConfiguration({});
    }).toThrow('"value" does not match any of the allowed types');
});

test('should validate semvercursor configuration', () => {
    expect(trueforge.validateConfiguration(validConfig).semvercursor).toBe(
        true,
    );
    expect(
        trueforge.validateConfiguration({
            ...validConfig,
            semvercursor: false,
        }).semvercursor,
    ).toBe(false);
    expect(
        trueforge.validateConfiguration({
            semvercursor: false,
        }).semvercursor,
    ).toBe(false);
    expect(
        trueforge.validateConfiguration(
            '' as unknown as ComponentConfiguration,
        ),
    ).toEqual({ concurrency: 2 });
});

testRegistryProvider(Trueforge, validConfig, {
    matchingUrls: ['oci.trueforge.org'],
    nonMatchingUrls: [
        'wrong.io',
        'eviloci.trueforge.org',
        'evil-oci.trueforge.org',
        'ociXtrueforgeXorg',
        '.oci.trueforge.org',
    ],
    sampleImage: {
        input: {
            name: 'test/image',
            registry: {
                url: 'oci.trueforge.org/test/image',
            },
        },
        expected: {
            name: 'test/image',
            registry: {
                url: 'https://oci.trueforge.org/test/image/v2',
            },
        },
    },
    maskConfig: {
        input: validConfig,
        expected: {
            username: 'user',
            token: 't***n',
        },
    },
    authPullConfig: {
        input: validConfig,
        expected: {
            username: 'user',
            password: 'token',
        },
    },
});
