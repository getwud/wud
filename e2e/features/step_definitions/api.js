const { Given, When, Then } = require('@cucumber/cucumber');

Given(/^I set (.*) header to (.*)$/, function setHeader(headerName, headerValue) {
    this.httpClient.addRequestHeader(headerName, headerValue);
});

Given(/^I set cookie to (.*)$/, function setCookie(cookie) {
    this.httpClient.addCookie(cookie);
});

Given(/^I set body to (.*)$/, function setBody(bodyValue) {
    this.httpClient.setRequestBody(bodyValue);
});

Given(
    /^I have basic authentication credentials (.*) and (.*)$/,
    function setBasicAuth(username, password) {
        this.httpClient.addHttpBasicAuthorizationHeader(username, password);
    },
);

Given(/^I set bearer token to (.*)$/, function setBearerToken(token) {
    this.httpClient.setBearerToken(token);
});

Given(/^I remove authorization header$/, function removeAuthHeader() {
    this.httpClient.removeRequestHeader('Authorization');
});

Given(/^I remove Content-Type header$/, function removeContentTypeHeader() {
    this.httpClient.removeRequestHeader('Content-Type');
});

When(/^I GET (.*)$/, async function httpGet(resource) {
    await this.httpClient.get(resource);
});

When(/^I POST to (.*)$/, async function httpPost(resource) {
    await this.httpClient.post(resource);
});

When(/^I PUT (.*)$/, async function httpPut(resource) {
    await this.httpClient.put(resource);
});

When(/^I DELETE (.*)$/, async function httpDelete(resource) {
    await this.httpClient.delete(resource);
});

When(/^I PATCH (.*)$/, async function httpPatch(resource) {
    await this.httpClient.patch(resource);
});

When(/^I request OPTIONS for (.*)$/, async function httpOptions(resource) {
    await this.httpClient.options(resource);
});

Then(/^response header (.*) should exist$/, function checkHeaderExists(header) {
    this.httpClient.assertResponseContainsHeader(header);
});

Then(/^response header (.*) should not exist$/, function checkHeaderNotExists(header) {
    this.httpClient.assertResponseContainsHeader(header, true);
});

Then(/^response body should be valid json$/, function checkValidJson() {
    this.httpClient.assertResponseBodyIsValidJson();
});

Then(/^response code should be (.*)$/, function checkResponseCode(responseCode) {
    this.httpClient.assertResponseCode(responseCode);
});

Then(/^response code should not be (.*)$/, function checkResponseCodeNot(responseCode) {
    this.httpClient.assertResponseCode(responseCode, true);
});

Then(/^response header (.*) should be (.*)$/, function checkHeaderValue(header, expression) {
    this.httpClient.assertHeaderValue(header, expression);
});

Then(/^response header (.*) should not be (.*)$/, function checkHeaderValueNot(header, expression) {
    this.httpClient.assertHeaderValue(header, expression, true);
});

Then(/^response body should contain (.*)$/, function checkBodyContains(expression) {
    this.httpClient.assertResponseBodyContainsExpression(expression);
});

Then(/^response body should not contain (.*)$/, function checkBodyNotContains(expression) {
    this.httpClient.assertResponseBodyContainsExpression(expression, true);
});

Then(
    /^response body path (.*) should be ((?!of type).*)$/,
    function checkBodyPath(path, value) {
        this.httpClient.assertPathInResponseBodyMatchesExpression(path, value);
    },
);

Then(
    /^response body path (.*) should not be ((?!of type).+)$/,
    function checkBodyPathNot(path, value) {
        this.httpClient.assertPathInResponseBodyMatchesExpression(path, value, true);
    },
);

Then(/^response body path (.*) should be of type array$/, function checkBodyPathArray(path) {
    this.httpClient.assertPathIsArray(path);
});

Then(
    /^response body path (.*) should be of type array with length (.*)$/,
    function checkBodyPathArrayLength(path, length) {
        this.httpClient.assertPathIsArrayWithLength(path, length);
    },
);

Given(
    /^I store the raw value (.*) as (.*) in scenario scope$/,
    function storeRawScenarioVar(value, variable) {
        this.httpClient.storeValueInScenarioScope(variable, value);
    },
);

Then(
    /^I store the value of response header (.*) as (.*) in scenario scope$/,
    function storeHeaderScenarioVar(headerName, variable) {
        this.httpClient.storeValueOfHeaderInScenarioScope(headerName, variable);
    },
);

Then(
    /^I store the value of body path (.*) as (.*) in scenario scope$/,
    function storeBodyPathScenarioVar(path, variable) {
        this.httpClient.storeValueOfResponseBodyPathInScenarioScope(path, variable);
    },
);

Then(
    /^I store the value of response header (.*) as (.*) in global scope$/,
    function storeHeaderGlobalVar(headerName, variable) {
        this.httpClient.storeValueOfHeaderInGlobalScope(headerName, variable);
    },
);

Then(
    /^I store the value of body path (.*) as (.*) in global scope$/,
    function storeBodyPathGlobalVar(path, variable) {
        this.httpClient.storeValueOfResponseBodyPathInGlobalScope(path, variable);
    },
);

Then(
    /^value of scenario variable (.*) should be (.*)$/,
    function checkScenarioVar(variableName, variableValue) {
        this.httpClient.assertScenarioVariableValue(variableName, variableValue);
    },
);
