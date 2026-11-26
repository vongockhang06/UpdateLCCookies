
const puppeteer = require('puppeteer');
const axios = require('axios');
const sodium = require('libsodium-wrappers');

// ==========================================
// Configuration
// ==========================================

const LEETCODE_URL = 'https://leetcode.com';
const LOGIN_URL = `${LEETCODE_URL}/accounts/login/`;

const GITHUB_API = 'https://api.github.com';

const email = process.env.LEETCODE_EMAIL;
const password = process.env.LEETCODE_PASSWORD;
const githubToken = process.env.GITHUB_TOKEN;
const repository = process.env.GITHUB_REPOSITORY;

// ==========================================
// Validate environment variables
// ==========================================

function validateEnvironment() {
    const required = {
        LEETCODE_EMAIL: email,
        LEETCODE_PASSWORD: password,
        GITHUB_TOKEN: githubToken,
        GITHUB_REPOSITORY: repository
    };

    for (const [name, value] of Object.entries(required)) {
        if (!value || !value.trim()) {
            throw new Error(`Missing environment variable: ${name}`);
        }
    }

    if (!repository.includes('/')) {
        throw new Error('Invalid GITHUB_REPOSITORY format.');
    }
}

// ==========================================
// GitHub API configuration
// ==========================================

const [owner, repo] = (repository || '').split('/');

const githubHeaders = {
    Authorization: `Bearer ${githubToken}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
};

// ==========================================
// Encrypt GitHub Secret
// ==========================================

async function encryptSecret(secretValue, publicKeyBase64) {
    await sodium.ready;

    const publicKey = sodium.from_base64(
        publicKeyBase64,
        sodium.base64_variants.ORIGINAL
    );

    const message = sodium.from_string(secretValue);

    const encryptedBytes = sodium.crypto_box_seal(
        message,
        publicKey
    );

    return sodium.to_base64(
        encryptedBytes,
        sodium.base64_variants.ORIGINAL
    );
}

// ==========================================
// Update GitHub Repository Secret
// ==========================================

async function updateGitHubSecret(secretName, secretValue) {
    console.log(`[INFO] Updating GitHub secret: ${secretName}`);

    // Correct public-key endpoint
    const publicKeyUrl =
        `${GITHUB_API}/repos/${owner}/${repo}/actions/secrets/public-key`;

    // Get repository public key
    const publicKeyResponse = await axios.get(
        publicKeyUrl,
        {
            headers: githubHeaders,
            timeout: 15000
        }
    );

    const {
        key_id: keyId,
        key: publicKey
    } = publicKeyResponse.data;

    if (!keyId || !publicKey) {
        throw new Error('GitHub public key response is invalid.');
    }

    // Encrypt secret
    const encryptedValue = await encryptSecret(
        secretValue,
        publicKey
    );

    // Update secret endpoint
    const secretUrl =
        `${GITHUB_API}/repos/${owner}/${repo}/actions/secrets/${secretName}`;

    const response = await axios.put(
        secretUrl,
        {
            encrypted_value: encryptedValue,
            key_id: keyId
        },
        {
            headers: githubHeaders,
            timeout: 15000
        }
    );

    if (response.status !== 201 && response.status !== 204) {
        throw new Error(
            `Unexpected GitHub API status: ${response.status}`
        );
    }

    console.log(`[SUCCESS] Updated ${secretName}`);
}

// ==========================================
// Retrieve LeetCode Cookies
// ==========================================

async function retrieveLeetCodeCookies(page) {
    console.log('[INFO] Opening LeetCode login page...');

    await page.goto(LOGIN_URL, {
        waitUntil: 'domcontentloaded',
        timeout: 30000
    });

    console.log('[INFO] Waiting for login form...');

    await page.waitForSelector('#id_login', {
        visible: true,
        timeout: 15000
    });

    await page.waitForSelector('#id_password', {
        visible: true,
        timeout: 15000
    });

    // Fill login credentials
    await page.type('#id_login', email);
    await page.type('#id_password', password);

    console.log('[INFO] Submitting login form...');

    await page.waitForSelector('button[type="submit"]', {
        visible: true,
        timeout: 10000
    });

    await page.click('button[type="submit"]');

    // Wait for authentication cookies
    // No cookie values are printed.
    let csrfCookie;
    let sessionCookie;

    const maxAttempts = 30;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1000));

        const cookies = await page.cookies(LEETCODE_URL);

        csrfCookie = cookies.find(
            cookie => cookie.name === 'csrftoken'
        );

        sessionCookie = cookies.find(
            cookie => cookie.name === 'LEETCODE_SESSION'
        );

        if (csrfCookie?.value && sessionCookie?.value) {
            console.log('[SUCCESS] Authentication cookies retrieved.');

            return {
                csrfToken: csrfCookie.value,
                session: sessionCookie.value
            };
        }
    }

    throw new Error(
        'Authentication cookies were not found. ' +
        'Login may have failed or additional verification may be required.'
    );
}

// ==========================================
// Main
// ==========================================

async function main() {
    let browser;

    try {
        validateEnvironment();

        console.log('================================');
        console.log('LeetCode Cookies Updater');
        console.log('================================');

        // Launch browser
        browser = await puppeteer.launch({
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox'
            ]
        });

        const page = await browser.newPage();

        page.setDefaultTimeout(15000);

        // Retrieve authentication cookies
        const {
            csrfToken,
            session
        } = await retrieveLeetCodeCookies(page);

        // Close browser before updating GitHub
        await browser.close();
        browser = null;

        // Update GitHub Secrets
        console.log('[INFO] Updating GitHub repository secrets...');

        await updateGitHubSecret(
            'LEETCODE_CSRF_TOKEN',
            csrfToken
        );

        await updateGitHubSecret(
            'LEETCODE_SESSION',
            session
        );

        console.log('================================');
        console.log('[SUCCESS] Cookie update completed.');
        console.log('================================');

    } catch (error) {
        console.error('[ERROR]', error.message);

        if (error.response) {
            console.error(
                '[HTTP STATUS]',
                error.response.status
            );

            if (error.response.data?.message) {
                console.error(
                    '[API MESSAGE]',
                    error.response.data.message
                );
            }
        }

        process.exitCode = 1;

    } finally {
        if (browser) {
            await browser.close().catch(() => {});
        }
    }
}

// ==========================================
// Execute
// ==========================================

main();
