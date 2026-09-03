const fs = require('fs');
const path = require('path');
const OAuthClient = require('intuit-oauth');
const { DATA_DIR } = require('../data-dir');

const TOKEN_PATH = path.join(DATA_DIR, 'tokens.json');

function createClient() {
  return new OAuthClient({
    clientId: process.env.QBO_CLIENT_ID,
    clientSecret: process.env.QBO_CLIENT_SECRET,
    environment: process.env.QBO_ENVIRONMENT || 'sandbox',
    redirectUri: process.env.QBO_REDIRECT_URI,
  });
}

function loadTokens() {
  try {
    return JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function saveTokens(token, realmId) {
  const data = {
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_in: token.expires_in,
    x_refresh_token_expires_in: token.x_refresh_token_expires_in,
    token_type: token.token_type,
    createdAt: token.createdAt || Date.now(),
    realmId,
  };
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(data, null, 2));
  return data;
}

function getAuthorizeUri() {
  const client = createClient();
  return client.authorizeUri({
    scope: [OAuthClient.scopes.Accounting],
    state: 'project-outreach',
  });
}

async function handleCallback(callbackUrl) {
  const client = createClient();
  const authResponse = await client.createToken(callbackUrl);
  const token = authResponse.getToken();
  const realmId = client.getToken().realmId || token.realmId;
  return saveTokens(token, realmId);
}

// Returns { client, realmId } with a valid access token, or null if not connected.
async function getValidClient() {
  const stored = loadTokens();
  if (!stored || !stored.refresh_token) return null;

  const client = createClient();
  client.setToken(stored);

  if (!client.isAccessTokenValid()) {
    try {
      const authResponse = await client.refresh();
      saveTokens(authResponse.getToken(), stored.realmId);
    } catch (err) {
      // Refresh token expired or revoked — user must reconnect
      return null;
    }
  }
  return { client, realmId: stored.realmId };
}

function disconnect() {
  try {
    fs.unlinkSync(TOKEN_PATH);
  } catch {}
}

module.exports = { getAuthorizeUri, handleCallback, getValidClient, disconnect };
