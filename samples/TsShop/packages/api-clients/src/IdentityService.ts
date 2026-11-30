// Plain fetch, routes kept as module constants.
const TOKEN_ROUTE = '/api/identity/token';
const ME_ROUTE = '/api/identity/me';

export class IdentityService {
  async token(user: string, password: string): Promise<string> {
    const res = await fetch(TOKEN_ROUTE, { method: 'POST', body: JSON.stringify({ user, password }) });
    return (await res.json()).token;
  }

  async me(token: string): Promise<unknown> {
    const res = await fetch(ME_ROUTE, { headers: { authorization: `Bearer ${token}` } });
    return res.json();
  }
}
