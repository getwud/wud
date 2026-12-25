const { Before, setDefaultTimeout } = require('@cucumber/cucumber');
const configuration = require('../../config');
const { HttpClient } = require('./httpClient');

setDefaultTimeout(20 * 1000);

Before(function initHttpClient() {
    this.httpClient = new HttpClient(
        configuration.protocol,
        `${configuration.host}:${configuration.port}`,
    );
    this.httpClient.addHttpBasicAuthorizationHeader(configuration.username, configuration.password);
    this.httpClient.addRequestHeader('Connection', 'close');
});
