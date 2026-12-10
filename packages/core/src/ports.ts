import type { AppState } from './types';

export interface StoragePort {
  load(): Promise<AppState | null>;
  save(state: AppState): Promise<void>;
}

export interface ClockPort {
  nowIso(): string;
  todayYmd(): string;
  nowLocalIso(): string;
}

export type IdGenerator = () => string;

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'MKCOL' | 'PROPFIND';

export interface HttpRequest {
  method: HttpMethod;
  url: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface HttpPort {
  request(req: HttpRequest): Promise<HttpResponse>;
}

/** Opaque handle representing a 256-bit AES-GCM key created by the injected CryptoPort. */
export interface SymmetricKeyHandle {
  readonly __brand: 'SymmetricKeyHandle';
}

export interface CryptoPort {
  randomBytes(length: number): Uint8Array;
  sha256Hex(data: Uint8Array): Promise<string>;
  deriveAesGcmKey(passphrase: Uint8Array, salt: Uint8Array, iterations: number): Promise<SymmetricKeyHandle>;
  exportKeyRaw(key: SymmetricKeyHandle): Promise<Uint8Array>;
  importKeyRaw(raw: Uint8Array): Promise<SymmetricKeyHandle>;
  encryptAesGcm(
    key: SymmetricKeyHandle,
    iv: Uint8Array,
    plaintext: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array>;
  decryptAesGcm(
    key: SymmetricKeyHandle,
    iv: Uint8Array,
    ciphertext: Uint8Array,
    aad: Uint8Array,
  ): Promise<Uint8Array | null>;
}
