import type { AdapterName } from './model-catalog';
import type { ChatMessage } from './wire/chat-wire';
import type { Lfm3Tool } from './wire/contract-lfm3';

/**
 * main ↔ engine protocol: one model in memory, the souffleur chosen by its LoRA adapter.
 * Spoken by the wllama engine (ADR-014) the way the transformers.js worker spoke it, so the
 * provider's queue and handlers did not change with the engine.
 */

export type ComputeDevice = 'webgpu' | 'wasm';

/** Files resolved by the manifest's `gguf` block (immutable versioned names, repo-relative). */
export interface AdapterFiles {
  /** e.g. 'gguf/lfm25-vl-1.6b-Q4_K_M.gguf' — shared by every souffleur and by vision. */
  baseFile: string;
  /** e.g. 'gguf/souffleur-chat-0.3.0-lora-f16.gguf' */
  adapterFile: string;
  /**
   * Every adapter of the gguf set, by souffleur. The engine loads those already in the cache with the base, once, and
   * picks one per request: switching souffleur neither reloads nor drops the chat's prompt cache. Absent: the
   * adapter above alone, as before.
   */
  setFiles?: Partial<Record<AdapterName, string>>;
  /**
   * The vision encoder, sent with a turn that may read an image (its files hold one, WebGPU): loaded with the set, it
   * serves the description too — no reload, so the chat keeps its prompt cache across an image turn. A load that has
   * it keeps it.
   */
  mmprojFile?: string;
}

export type MainToWorker =
  | ({ type: 'prepare'; id: number; adapter: AdapterName; device: ComputeDevice } & AdapterFiles)
  | ({
      type: 'generate';
      id: number;
      adapter: AdapterName;
      device: ComputeDevice;
      prompt: string;
      maxNewTokens: number;
      /** Console trace of the raw output. */
      debug?: boolean;
    } & AdapterFiles)
  | ({
      /**
       * LFM3 (ADR-003): chat messages and tools, rendered by the model's own template (jinja) in the engine;
       * the calls come back parsed, in `done`.
       */
      type: 'chat';
      id: number;
      adapter: AdapterName;
      device: ComputeDevice;
      messages: ChatMessage[];
      tools?: readonly Lfm3Tool[];
      maxNewTokens: number;
      debug?: boolean;
      /**
       * The boot warm-up: its prompt cache is saved once read and restored at the next app starts (ADR-018) —
       * 8 ms instead of the 41 s (M5, WebGPU) or 130 s (CPU) that reading the system message and tools takes.
       */
      persist?: boolean;
    } & AdapterFiles)
  | ({
      /** Prefill a prompt prefix into the cache so the next turn starting with it is fast. */
      type: 'warm';
      id: number;
      adapter: AdapterName;
      device: ComputeDevice;
      prefix: string;
    } & AdapterFiles)
  | {
      /**
       * read_file(image): the base WITHOUT adapter plus the vision encoder (mmproj) — the
       * pristine model, the one the encoder was trained with: in the set's load, every adapter at 0.
       */
      type: 'describe-image';
      id: number;
      device: ComputeDevice;
      blob: Blob;
      question: string;
      maxNewTokens: number;
      baseFile: string;
      mmprojFile: string;
      /** The gguf set: a load the description causes takes its cached adapters, so the next turn reloads nothing. */
      setFiles?: Partial<Record<AdapterName, string>>;
      debug?: boolean;
    }
  | { type: 'abort' }
  | { type: 'dispose' };

export interface WorkerFileProgress {
  file: string;
  loaded: number;
  total: number;
  done: boolean;
}

export type WorkerToMain =
  | ({ type: 'progress'; id: number } & WorkerFileProgress)
  | { type: 'ready'; id: number; adapter: AdapterName | 'vision'; ms: number }
  | { type: 'chunk'; id: number; delta: string }
  /** `chat` only: a call has its name and its arguments are still being written — the wait the user sees. */
  | { type: 'tool-start'; id: number; name: string }
  | {
      type: 'done';
      id: number;
      usage: { inputTokens: number; outputTokens: number; ttftMs: number; durationMs: number };
      /** `chat` only: the calls the template's parser found, arguments as streamed (a JSON string). */
      toolCalls?: { name: string; arguments: string }[];
    }
  | { type: 'error'; id: number; message: string }
  /**
   * The GPU died under the model (WebGPU's device lost): the engine runs everything on the CPU from now on, and the
   * provider remembers it for this device.
   */
  | { type: 'gpu-lost' };

/** What the provider talks to: the worker's message surface, in the same thread. */
export interface WorkerLike {
  postMessage(msg: MainToWorker): void;
  onmessage: ((event: { data: WorkerToMain }) => void) | null;
}

export interface EngineLike extends WorkerLike {
  /** true when every file (repo-relative) is already in the local cache. */
  isCached(files: readonly string[]): Promise<boolean>;
  /** Puts a file (repo-relative) in the local cache without loading any model. */
  download(file: string, onProgress?: (loaded: number, total: number) => void): Promise<void>;
}
