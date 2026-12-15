import https from 'node:https';

export interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface HttpRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /** Client certificate options for mutual TLS (Swish). */
  agent?: https.Agent;
  timeoutMs?: number;
}

/** Small HTTPS helper on node:https, used where fetch cannot present a client certificate. */
export function httpsRequest(req: HttpRequest): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const r = https.request(
      req.url,
      { method: req.method, headers: req.headers, agent: req.agent, timeout: req.timeoutMs ?? 15_000 },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    r.on('timeout', () => r.destroy(new Error(`Request to ${req.url} timed out`)));
    r.on('error', reject);
    if (req.body) r.write(req.body);
    r.end();
  });
}
