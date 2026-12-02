import axios from 'axios';
import * as admin from 'firebase-admin';
import { defineSecret } from 'firebase-functions/params';
import type { Request, Response } from 'express';
import { admin as centralizedAdmin } from '../../firebase-admin-init';

// Initialize Firebase Admin if not already done
if (!admin.apps.length) {
  try {
    // For local development with emulator
    if (process.env.FUNCTIONS_EMULATOR === 'true') {
      console.log('Initializing Firebase Admin with emulator configuration');
      admin.initializeApp({
        projectId: 'alpha-vantage-proxy-api',  // Hardcoded project ID for emulator
        credential: admin.credential.applicationDefault(),
        databaseURL: 'http://localhost:8080?ns=alpha-vantage-proxy-api'
      });

      // Point to the auth emulator
      process.env.FIREBASE_AUTH_EMULATOR_HOST = 'localhost:9099';
    } else {
      // For production - will use Application Default Credentials
      console.log('Initializing Firebase Admin with Application Default Credentials');
      admin.initializeApp({
        credential: admin.credential.applicationDefault(),
        databaseURL: 'https://alpha-vantage-proxy-api.firebaseio.com'
      });
    }
    console.log('Firebase Admin initialized successfully');
  } catch (error) {
    console.error('Failed to initialize Firebase Admin:', error);
    throw error;
  }
}

/**
 * Verifies a Firebase ID token and returns the decoded token.
 * Adds detailed logging for debugging token signature issues.
 * @param {string} idToken The Firebase ID token from the Authorization header.
 * @return {Promise<DecodedIdToken | null>} The decoded token or null if invalid.
 */
export async function authenticateFirebaseUser(
  idToken: string
): Promise<admin.auth.DecodedIdToken | null> {
  if (!idToken) {
    console.warn('No ID token provided for authentication.');
    return null;
  }

  // The token is expected to be passed without the 'Bearer ' prefix here.
  const token = idToken.startsWith('Bearer ') ? idToken.split(' ')[1] : idToken;

  try {
    console.log('Verifying Firebase ID token...');
    console.log(`Token received (first 15 chars): ${token.substring(0, 15)}...`);
    console.log(`Token length: ${token.length}`);
    console.log(`Auth Emulator Host from env: ${process.env.FIREBASE_AUTH_EMULATOR_HOST}`);

    // verifyIdToken will automatically use the emulator if the host env var is set.
    const decodedToken = await centralizedAdmin.auth().verifyIdToken(token, true);
    console.log('ID token verified successfully. UID:', decodedToken.uid);
    return decodedToken;

  } catch (error: any) {
    console.error('Error verifying Firebase ID token:', error.message);
    console.error(`Error Code: ${error.code}`);
    // Provide specific guidance for the most likely error cause.
    if (error.code === 'auth/argument-error') {
      console.error('Detailed error: The ID token is malformed or has an invalid signature. This can happen if the token is signed with a different project\'s service account, or if the Auth emulator is not configured correctly on the backend.');
    }
    return null;
  }
}

/**
 * Validates that the request has a valid Firebase ID token in the Authorization header.
 * @param req The Express request object
 * @param res The Express response object
 * @returns The decoded token if valid, otherwise null (and sends an error response)
 */
export async function validateFirebaseAuth(
  req: any,
  res: any
): Promise<admin.auth.DecodedIdToken | null> {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    console.warn('No authorization token found');
    res.status(401).json({ error: 'Unauthorized', message: 'No authentication token provided' });
    return null;
  }

  const token = authHeader.split(' ')[1];
  const decodedToken = await authenticateFirebaseUser(token);

  if (!decodedToken) {
    console.warn('Invalid or expired token');
    res.status(403).json({ error: 'Forbidden', message: 'Invalid or expired token' });
    return null;
  }

  return decodedToken;
}

// ── Google OIDC service-account auth (partner surface) ──────────────────────
// These two secrets are the single declaration site — partner-handler-base
// re-exports them so handlers mount them via functionOptions.secrets.

export const allowedServiceAccounts = defineSecret('ALLOWED_SERVICE_ACCOUNT_EMAILS');
export const expectedGoogleAudience = defineSecret('EXPECTED_GOOGLE_AUDIENCE');

/**
 * Validate a Google OIDC ID token via tokeninfo endpoint and return decoded info if valid.
 * WARNING: This calls Google's tokeninfo endpoint; suitable for low-QPS internal admin calls.
 */
export async function validateGoogleOidcToken(idToken: string): Promise<any | null> {
  try {
    const { data } = await axios.get('https://oauth2.googleapis.com/tokeninfo', {
      params: { id_token: idToken },
      timeout: 5000,
    });
    // data.iss should be Google accounts; email may be present for service accounts
    if (!data || !data.iss) return null;
    const iss = String(data.iss);
    if (iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') return null;
    return data; // includes fields like email, aud, sub, exp, etc.
  } catch (e) {
    return null;
  }
}

/**
 * Shared CSV-config reader: emulator/local resolves env vars (first
 * non-empty wins); production resolves the Secret-Manager param mounted by
 * Functions. Unresolvable → [] — callers decide whether empty means
 * fail-closed.
 */
function readCsvConfig(
  secret: { value: () => string },
  envVars: string[],
  lowercase = false,
): string[] {
  const parse = (val: string | null | undefined): string[] =>
    (val || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (lowercase ? s.toLowerCase() : s));

  if (process.env.FUNCTIONS_EMULATOR === 'true') {
    for (const envVar of envVars) {
      const raw = process.env[envVar];
      if (raw) return parse(raw);
    }
    return [];
  }
  try {
    return parse(String(secret.value() ?? ''));
  } catch {
    return [];
  }
}

/**
 * Read the allowlist of service account emails.
 * Source: process.env.ALLOWED_SERVICE_ACCOUNT_EMAILS (emulator) or the
 * ALLOWED_SERVICE_ACCOUNT_EMAILS secret (production).
 * Values are normalized to lowercase and trimmed.
 */
export function getAllowedServiceAccounts(): string[] {
  return readCsvConfig(allowedServiceAccounts, ['ALLOWED_SERVICE_ACCOUNT_EMAILS'], true);
}

/**
 * Expected Google audiences for Google ID tokens.
 * Supports comma-separated values so you can accept multiple audiences
 * (e.g., shared CF base host and specific function URLs).
 * An empty array means the surface is misconfigured — callers must reject
 * (fail-closed); an absent audience config is never "no enforcement".
 * @returns Array of accepted audiences (normalized, trimmed).
 */
export function getExpectedGoogleAudiences(): string[] {
  return readCsvConfig(expectedGoogleAudience, ['EXPECTED_GOOGLE_AUDIENCE', 'PARTNER_AUDIENCE']);
}

/**
 * Parse a JWT payload without verification to quickly inspect iss/aud.
 * Use only for hints before full verification (e.g., tokeninfo/Admin SDK).
 * @param token The JWT string.
 * @returns The decoded payload object or null on failure.
 */
export function decodeJwtPayload(token: string): any | null {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const payload = parts[1]
      .replace(/-/g, '+')
      .replace(/_/g, '/');
    const json = Buffer.from(payload, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

// ── authenticateServiceAccount ───────────────────────────────────────────────

/** Verified partner-surface principal — an allowlisted service account. */
export interface ServiceAccountPrincipal {
  serviceAccountEmail: string;
}

/** Injectable seams for authenticateServiceAccount (defaults hit real config/tokeninfo). */
export interface ServiceAccountAuthDeps {
  /** OIDC token verification — defaults to Google tokeninfo. */
  validateToken?: (idToken: string) => Promise<any | null>;
  /** Allowlist source — defaults to the ALLOWED_SERVICE_ACCOUNT_EMAILS secret. */
  getAllowedServiceAccountEmails?: () => string[];
  /** Audience config source — defaults to the EXPECTED_GOOGLE_AUDIENCE secret. */
  getExpectedAudiences?: () => string[];
  now?: () => Date;
}

/** Partner error envelope — same shape every partner error emitter uses. */
function sendPartnerAuthError(
  res: Response,
  status: number,
  code: string,
  message: string,
  now: () => Date,
): void {
  res.status(status).json({
    ok: false,
    error: message,
    code,
    timestamp: now().toISOString(),
  });
}

/**
 * SA-only authentication for the partner surface (Thread #291, Task #305).
 *
 * The single structural gate replacing the opt-in `authenticateRequestEither`
 * + inline `serviceAccountEmail` check pattern: OIDC-only (no Firebase path —
 * Firebase tokens get an explicit 403), allowlist and audience enforced
 * inside, and fail-closed when EXPECTED_GOOGLE_AUDIENCE is unconfigured.
 * Emits no CORS headers — the partner surface is server-to-server.
 *
 * Returns the verified principal on success; on failure sends the partner
 * error envelope and returns null. Migrated handlers are one line:
 * `const sa = await authenticateServiceAccount(req, res); if (!sa) return;`
 */
export async function authenticateServiceAccount(
  req: Request,
  res: Response,
  deps: ServiceAccountAuthDeps = {},
): Promise<ServiceAccountPrincipal | null> {
  const now = deps.now ?? (() => new Date());
  const validateToken = deps.validateToken ?? validateGoogleOidcToken;
  const getAllowed = deps.getAllowedServiceAccountEmails ?? getAllowedServiceAccounts;
  const getAudiences = deps.getExpectedAudiences ?? getExpectedGoogleAudiences;

  try {
    // Strict Bearer-only — unlike `either` there is no raw-token leniency
    // on a server-to-server surface; anything else is a malformed credential.
    const match = /^Bearer (\S+)$/.exec(String(req.headers?.authorization ?? ''));
    const idToken = match?.[1];
    if (!idToken) {
      sendPartnerAuthError(res, 401, 'UNAUTHENTICATED', 'No authentication token provided.', now);
      return null;
    }

    // Firebase ID tokens are issued by securetoken.google.com — detect and
    // reject explicitly instead of burning a tokeninfo call that can only fail.
    const payload = decodeJwtPayload(idToken);
    const iss = String(payload?.iss || '');
    if (iss.includes('securetoken.google.com')) {
      console.warn('saAuth.firebase_token_rejected', { iss });
      sendPartnerAuthError(res, 403, 'FORBIDDEN', 'Service account authentication is required.', now);
      return null;
    }

    // Fail-closed: an unconfigured audience is a server misconfiguration, not
    // "no enforcement" — the audit's F-class finding was exactly this silent skip.
    const expectedAuds = getAudiences();
    if (expectedAuds.length === 0) {
      console.error('saAuth.audience_not_configured');
      sendPartnerAuthError(res, 500, 'INTERNAL_ERROR', 'Internal server error', now);
      return null;
    }

    const decoded = await validateToken(idToken);
    if (!decoded) {
      console.warn('saAuth.tokeninfo_invalid');
      sendPartnerAuthError(res, 401, 'UNAUTHENTICATED', 'Invalid or expired token.', now);
      return null;
    }

    if (!expectedAuds.includes(String(decoded.aud))) {
      console.warn('saAuth.aud_mismatch', { got: decoded.aud });
      sendPartnerAuthError(res, 403, 'FORBIDDEN', 'Google ID token audience mismatch.', now);
      return null;
    }

    const email = String(decoded.email || '').toLowerCase();
    if (!email || !getAllowed().includes(email)) {
      console.warn('saAuth.email_not_allowlisted', { email });
      sendPartnerAuthError(res, 403, 'FORBIDDEN', 'Invalid or unauthorized Google ID token.', now);
      return null;
    }

    return { serviceAccountEmail: email };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown';
    console.error('saAuth.error', { error: message });
    sendPartnerAuthError(res, 500, 'INTERNAL_ERROR', 'Internal server error', now);
    return null;
  }
}

