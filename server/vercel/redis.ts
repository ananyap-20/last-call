// The few Redis commands we need, over the Upstash REST API.
export type Command = (string | number)[];

const TIMEOUT_MS = 8000;

export class Redis {
  readonly #url: string;
  readonly #token: string;

  constructor(url: string, token: string) {
    this.#url = url.replace(/\/+$/, '');
    this.#token = token;
  }

  async #send(path: string, body: unknown): Promise<unknown> {
    const response = await fetch(this.#url + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.#token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Room storage answered ${response.status}`);
    }
    return response.json();
  }

  async run<T>(...command: Command): Promise<T> {
    return ((await this.#send('', command)) as { result: T }).result;
  }

  /** All commands or none. */
  async all(commands: Command[]): Promise<void> {
    await this.#send('/multi-exec', commands);
  }
}
