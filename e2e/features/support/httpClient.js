'use strict';

const assert = require('assert');
const { JSONPath } = require('jsonpath-plus');

const globalVariables = {};

function findHeaderKey(headers, name) {
    const lowerName = name.toLowerCase();
    return Object.keys(headers).find((key) => key.toLowerCase() === lowerName);
}

class HttpClient {
    constructor(scheme, domain, options = {}) {
        this.domain = `${scheme}://${domain}`;
        this.headers = {};
        this.cookies = [];
        this.requestBody = '';
        this.httpResponse = {
            statusCode: 0,
            headers: {},
            body: '',
        };
        this.scenarioVariables = {};
        this.variableChar = options.variableChar || '`';
    }

    replaceVariables(input) {
        if (!input || typeof input !== 'string') {
            return input;
        }

        let result = input;
        let offset = 0;

        while (offset < result.length) {
            const startIndex = result.indexOf(this.variableChar, offset);
            if (startIndex < 0) {
                break;
            }
            const endIndex = result.indexOf(this.variableChar, startIndex + 1);
            if (endIndex <= startIndex) {
                break;
            }

            const variableName = result.slice(startIndex + 1, endIndex);
            const hasScenarioVar = Object.prototype.hasOwnProperty.call(
                this.scenarioVariables,
                variableName,
            );
            const hasGlobalVar = Object.prototype.hasOwnProperty.call(
                globalVariables,
                variableName,
            );

            if (hasScenarioVar || hasGlobalVar) {
                const variableValue = hasScenarioVar
                    ? this.scenarioVariables[variableName]
                    : globalVariables[variableName];
                const replacement = String(variableValue);
                result = result.slice(0, startIndex) + replacement + result.slice(endIndex + 1);
                offset = startIndex + replacement.length;
            } else {
                offset = endIndex + 1;
            }
        }

        return result;
    }

    addRequestHeader(name, value) {
        const resolvedName = this.replaceVariables(name);
        const resolvedValue = this.replaceVariables(value);
        const existingKey = findHeaderKey(this.headers, resolvedName);
        if (existingKey) {
            this.headers[existingKey] = `${this.headers[existingKey]},${resolvedValue}`;
        } else {
            this.headers[resolvedName] = resolvedValue;
        }
    }

    setRequestHeader(name, value) {
        const resolvedName = this.replaceVariables(name);
        const resolvedValue = this.replaceVariables(value);
        this.removeRequestHeader(resolvedName);
        this.headers[resolvedName] = resolvedValue;
    }

    removeRequestHeader(name) {
        const resolvedName = this.replaceVariables(name);
        const existingKey = findHeaderKey(this.headers, resolvedName);
        if (existingKey) {
            delete this.headers[existingKey];
        }
    }

    addHttpBasicAuthorizationHeader(username, password) {
        const resolvedUser = this.replaceVariables(username);
        const resolvedPassword = this.replaceVariables(password);
        const encoded = Buffer.from(`${resolvedUser}:${resolvedPassword}`).toString('base64');
        this.setRequestHeader('Authorization', `Basic ${encoded}`);
    }

    setBearerToken(token) {
        const resolvedToken = this.replaceVariables(token);
        this.setRequestHeader('Authorization', `Bearer ${resolvedToken}`);
    }

    addCookie(cookie) {
        const resolvedCookie = this.replaceVariables(cookie);
        this.cookies.push(resolvedCookie);
    }

    setRequestBody(body) {
        this.requestBody = this.replaceVariables(body);
    }

    getResponseObject() {
        return this.httpResponse;
    }

    async sendRequest(method, resource) {
        const resolvedResource = this.replaceVariables(resource);
        const url = `${this.domain}${resolvedResource}`;
        const headers = { ...this.headers };

        if (this.cookies.length > 0) {
            const cookieKey = findHeaderKey(headers, 'Cookie') || 'Cookie';
            const existingCookie = headers[cookieKey];
            const cookieString = this.cookies.join('; ');
            headers[cookieKey] = existingCookie
                ? `${existingCookie}; ${cookieString}`
                : cookieString;
        }

        const fetchOptions = {
            method,
            headers,
            redirect: method === 'OPTIONS' ? 'follow' : 'manual',
        };

        if (method !== 'GET' && method !== 'HEAD' && this.requestBody.length > 0) {
            fetchOptions.body = this.requestBody;
        }

        const response = await fetch(url, fetchOptions);
        const body = await response.text();

        const responseHeaders = {};
        response.headers.forEach((value, key) => {
            responseHeaders[key.toLowerCase()] = value;
        });

        this.httpResponse = {
            statusCode: response.status,
            headers: responseHeaders,
            body,
        };

        return this.httpResponse;
    }

    get(resource) {
        return this.sendRequest('GET', resource);
    }

    post(resource) {
        return this.sendRequest('POST', resource);
    }

    put(resource) {
        return this.sendRequest('PUT', resource);
    }

    delete(resource) {
        return this.sendRequest('DELETE', resource);
    }

    patch(resource) {
        return this.sendRequest('PATCH', resource);
    }

    options(resource) {
        return this.sendRequest('OPTIONS', resource);
    }

    evaluateJsonPath(pathExpression) {
        const resolvedPath = this.replaceVariables(pathExpression);
        const parsed = JSON.parse(this.httpResponse.body);
        const result = JSONPath({ path: resolvedPath, json: parsed });
        return result.length > 0 ? result[0] : null;
    }

    storeValueInScenarioScope(variableName, value) {
        this.scenarioVariables[variableName] = this.replaceVariables(value);
    }

    storeValueOfResponseBodyPathInScenarioScope(pathExpression, variableName) {
        this.scenarioVariables[variableName] = this.evaluateJsonPath(pathExpression);
    }

    storeValueOfHeaderInScenarioScope(headerName, variableName) {
        const resolvedHeader = this.replaceVariables(headerName).toLowerCase();
        this.scenarioVariables[variableName] = this.httpResponse.headers[resolvedHeader];
    }

    storeValueOfResponseBodyPathInGlobalScope(pathExpression, variableName) {
        globalVariables[variableName] = this.evaluateJsonPath(pathExpression);
    }

    storeValueOfHeaderInGlobalScope(headerName, variableName) {
        const resolvedHeader = this.replaceVariables(headerName).toLowerCase();
        globalVariables[variableName] = this.httpResponse.headers[resolvedHeader];
    }

    assertResponseCode(expectedCode, negate = false) {
        const expected = String(this.replaceVariables(expectedCode));
        const actual = String(this.httpResponse.statusCode);
        const matches = actual === expected;
        if (negate) {
            assert.ok(
                !matches,
                `Expected response code NOT to be ${expected}, got ${actual}\nBody: ${this.httpResponse.body}`,
            );
        } else {
            assert.strictEqual(
                actual,
                expected,
                `Expected response code ${expected}, got ${actual}\nBody: ${this.httpResponse.body}`,
            );
        }
    }

    assertResponseContainsHeader(headerName, negate = false) {
        const resolvedHeader = this.replaceVariables(headerName).toLowerCase();
        const exists = Object.prototype.hasOwnProperty.call(
            this.httpResponse.headers,
            resolvedHeader,
        );
        if (negate) {
            assert.ok(!exists, `Expected response header "${headerName}" NOT to exist`);
        } else {
            assert.ok(exists, `Expected response header "${headerName}" to exist`);
        }
    }

    assertHeaderValue(headerName, expression, negate = false) {
        const resolvedHeader = this.replaceVariables(headerName).toLowerCase();
        const resolvedExpression = this.replaceVariables(expression);
        const actual = this.httpResponse.headers[resolvedHeader];
        const regex = new RegExp(resolvedExpression);
        const matches = actual !== undefined && regex.test(actual);
        if (negate) {
            assert.ok(
                !matches,
                `Expected response header "${headerName}" ("${actual}") NOT to match /${resolvedExpression}/`,
            );
        } else {
            assert.ok(
                matches,
                `Expected response header "${headerName}" ("${actual}") to match /${resolvedExpression}/`,
            );
        }
    }

    assertResponseBodyIsValidJson() {
        try {
            JSON.parse(this.httpResponse.body);
        } catch (err) {
            assert.fail(
                `Expected response body to be valid JSON (${err.message})\nBody: ${this.httpResponse.body}`,
            );
        }
    }

    assertResponseBodyContainsExpression(expression, negate = false) {
        const resolvedExpression = this.replaceVariables(expression);
        const regex = new RegExp(resolvedExpression);
        const matches = regex.test(this.httpResponse.body);
        if (negate) {
            assert.ok(
                !matches,
                `Expected response body NOT to match /${resolvedExpression}/\nBody: ${this.httpResponse.body}`,
            );
        } else {
            assert.ok(
                matches,
                `Expected response body to match /${resolvedExpression}/\nBody: ${this.httpResponse.body}`,
            );
        }
    }

    assertPathInResponseBodyMatchesExpression(pathExpression, expression, negate = false) {
        const resolvedExpression = this.replaceVariables(expression);
        const regex = new RegExp(resolvedExpression);
        const actual = this.evaluateJsonPath(pathExpression);
        const matches = regex.test(actual);
        if (negate) {
            assert.ok(
                !matches,
                `Expected body path "${pathExpression}" (value: ${JSON.stringify(actual)}) NOT to match /${resolvedExpression}/`,
            );
        } else {
            assert.ok(
                matches,
                `Expected body path "${pathExpression}" (value: ${JSON.stringify(actual)}) to match /${resolvedExpression}/`,
            );
        }
    }

    assertPathIsArray(pathExpression) {
        const actual = this.evaluateJsonPath(pathExpression);
        assert.ok(
            Array.isArray(actual),
            `Expected body path "${pathExpression}" to be an array, got ${typeof actual} (${JSON.stringify(actual)})`,
        );
    }

    assertPathIsArrayWithLength(pathExpression, expectedLength) {
        const resolvedLength = String(this.replaceVariables(expectedLength));
        const actual = this.evaluateJsonPath(pathExpression);
        assert.ok(
            Array.isArray(actual),
            `Expected body path "${pathExpression}" to be an array, got ${typeof actual}`,
        );
        assert.strictEqual(
            String(actual.length),
            resolvedLength,
            `Expected body path "${pathExpression}" array length to be ${resolvedLength}, got ${actual.length}`,
        );
    }

    assertScenarioVariableValue(variableName, expectedValue) {
        const resolvedExpected = this.replaceVariables(expectedValue);
        const actual = String(this.scenarioVariables[variableName]);
        assert.strictEqual(
            actual,
            resolvedExpected,
            `Expected scenario variable "${variableName}" to be "${resolvedExpected}", got "${actual}"`,
        );
    }
}

module.exports = { HttpClient };
