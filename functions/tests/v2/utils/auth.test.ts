import type { Request, Response } from 'express';
import { authenticateServiceAccount, type ServiceAccountAuthDeps } from '../../../src/v2/utils/auth';

const FIXED_NOW = new Date('2026-11-29T00:00:00.000Z');
const EXPECTED_AUD = 'https://us-central1-alpha-vantage-proxy-api.cloudfunctions.net';
const ALLOWED_SA = 'st-backend@partner-project.iam.gserviceaccount.com';

interface MockResponse {
  status: jest.Mock;
  json: jest.Mock;
  set: jest.Mock;
  setHeader: jest.Mock;
}

function mockResponse(): MockResponse {
  const res: MockResponse = {
    status: jest.fn(),
    json: jest.fn(),
    set: jest.fn(),
    setHeader: jest.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  res.set.mockReturnValue(res);
  res.setHeader.mockReturnValue(res);
  return res;
}

/** Builds a structurally valid (unsigned) JWT for decode-only pre-checks. */
function fakeJwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${enc({ alg: 'RS256' })}.${enc(payload)}.sig`;
}

function createRequest(authorization?: string): Partial<Request> {
  return { headers: authorization ? { authorization } : {} } as Partial<Request>;
}

function buildDeps(overrides: Partial<ServiceAccountAuthDeps> = {}): ServiceAccountAuthDeps {
  return {
    validateToken: jest.fn().mockResolvedValue({
      iss: 'accounts.google.com',
      aud: EXPECTED_AUD,
      email: ALLOWED_SA,
    }),
    getAllowedServiceAccountEmails: () => [ALLOWED_SA],
    getExpectedAudiences: () => [EXPECTED_AUD],
    now: () => FIXED_NOW,
    ...overrides,
  };
}

describe('authenticateServiceAccount', () => {
  it('returns the service account principal for a valid allowlisted OIDC token', async () => {
    const res = mockResponse();
    const result = await authenticateServiceAccount(
      createRequest(`Bearer ${fakeJwt({ iss: 'accounts.google.com', aud: EXPECTED_AUD })}`) as Request,
      res as unknown as Response,
      buildDeps(),
    );
    expect(result).toEqual({ serviceAccountEmail: ALLOWED_SA });
    expect(res.status).not.toHaveBeenCalled();
  });

  it('lowercases the principal email before allowlist comparison', async () => {
    const res = mockResponse();
    const deps = buildDeps({
      validateToken: jest.fn().mockResolvedValue({
        iss: 'accounts.google.com',
        aud: EXPECTED_AUD,
        email: ALLOWED_SA.toUpperCase(),
      }),
    });
    const result = await authenticateServiceAccount(
      createRequest('Bearer x.y.z') as Request,
      res as unknown as Response,
      deps,
    );
    expect(result).toEqual({ serviceAccountEmail: ALLOWED_SA });
  });

  it('rejects 401 when the Authorization header is missing', async () => {
    const res = mockResponse();
    const deps = buildDeps();
    const result = await authenticateServiceAccount(
      createRequest() as Request,
      res as unknown as Response,
      deps,
    );
    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: 'UNAUTHENTICATED' }));
    expect(deps.validateToken).not.toHaveBeenCalled();
  });

  it('rejects 401 when the Bearer token is empty', async () => {
    const res = mockResponse();
    const result = await authenticateServiceAccount(
      createRequest('Bearer ') as Request,
      res as unknown as Response,
      buildDeps(),
    );
    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('rejects 401 for malformed schemes — no raw-token leniency', async () => {
    for (const authorization of ['Bearer', 'Basic abc123', 'token x.y.z', 'Bearer  x.y.z']) {
      const res = mockResponse();
      const result = await authenticateServiceAccount(
        createRequest(authorization) as Request,
        res as unknown as Response,
        buildDeps(),
      );
      expect(result).toBeNull();
      expect(res.status).toHaveBeenCalledWith(401);
    }
  });

  it('rejects 403 when the verified token carries no email', async () => {
    const res = mockResponse();
    const deps = buildDeps({
      validateToken: jest.fn().mockResolvedValue({
        iss: 'accounts.google.com',
        aud: EXPECTED_AUD,
      }),
    });
    const result = await authenticateServiceAccount(
      createRequest('Bearer x.y.z') as Request,
      res as unknown as Response,
      deps,
    );
    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('rejects 401 when tokeninfo verification fails', async () => {
    const res = mockResponse();
    const result = await authenticateServiceAccount(
      createRequest('Bearer x.y.z') as Request,
      res as unknown as Response,
      buildDeps({ validateToken: jest.fn().mockResolvedValue(null) }),
    );
    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('rejects 403 for a Firebase ID token — never attempts OIDC validation', async () => {
    const res = mockResponse();
    const deps = buildDeps();
    const firebaseJwt = fakeJwt({
      iss: 'https://securetoken.google.com/alpha-vantage-proxy-api',
      aud: 'alpha-vantage-proxy-api',
      sub: 'uid-123',
    });
    const result = await authenticateServiceAccount(
      createRequest(`Bearer ${firebaseJwt}`) as Request,
      res as unknown as Response,
      deps,
    );
    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(deps.validateToken).not.toHaveBeenCalled();
  });

  it('rejects 500 fail-closed when EXPECTED_GOOGLE_AUDIENCE is unconfigured', async () => {
    const res = mockResponse();
    const result = await authenticateServiceAccount(
      createRequest('Bearer x.y.z') as Request,
      res as unknown as Response,
      buildDeps({ getExpectedAudiences: () => [] }),
    );
    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: 'INTERNAL_ERROR' }));
  });

  it('rejects 403 when the token audience is not in EXPECTED_GOOGLE_AUDIENCE', async () => {
    const res = mockResponse();
    const deps = buildDeps({
      validateToken: jest.fn().mockResolvedValue({
        iss: 'accounts.google.com',
        aud: 'https://attacker.example.com',
        email: ALLOWED_SA,
      }),
    });
    const result = await authenticateServiceAccount(
      createRequest('Bearer x.y.z') as Request,
      res as unknown as Response,
      deps,
    );
    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('rejects 403 for a valid OIDC token whose email is not allowlisted', async () => {
    const res = mockResponse();
    const deps = buildDeps({
      validateToken: jest.fn().mockResolvedValue({
        iss: 'accounts.google.com',
        aud: EXPECTED_AUD,
        email: 'stranger@other-project.iam.gserviceaccount.com',
      }),
    });
    const result = await authenticateServiceAccount(
      createRequest('Bearer x.y.z') as Request,
      res as unknown as Response,
      deps,
    );
    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('rejects 500 when an injected dep throws unexpectedly', async () => {
    const res = mockResponse();
    const result = await authenticateServiceAccount(
      createRequest('Bearer x.y.z') as Request,
      res as unknown as Response,
      buildDeps({ validateToken: jest.fn().mockRejectedValue(new Error('network blew up')) }),
    );
    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: 'INTERNAL_ERROR' }));
  });

  it('never sets CORS headers — partner surface is server-to-server', async () => {
    const res = mockResponse();
    await authenticateServiceAccount(
      createRequest() as Request,
      res as unknown as Response,
      buildDeps(),
    );
    expect(res.set).not.toHaveBeenCalled();
    expect(res.setHeader).not.toHaveBeenCalled();
  });
});
