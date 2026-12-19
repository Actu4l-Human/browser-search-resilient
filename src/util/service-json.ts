import { config } from '../config.js';

export class ServiceJsonError extends Error {}

/** Limit the bytes exposed by fetch, including after HTTP decompression. */
export async function readServiceJson(response: Response, service: string): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new ServiceJsonError(`${service} returned an empty response`);

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const limit = config.maxResponseBytes;
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (!done) {
        bytes += value.byteLength;
        if (bytes > limit) throw new ServiceJsonError(`${service} response exceeded ${limit} bytes`);
      }
      try {
        text += decoder.decode(value, { stream: !done });
      } catch {
        throw new ServiceJsonError(`${service} returned invalid UTF-8`);
      }
      if (done) break;
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }

  try {
    return JSON.parse(text);
  } catch {
    // Node's SyntaxError may contain a fragment of the private service response.
    throw new ServiceJsonError(`${service} returned invalid JSON`);
  }
}
