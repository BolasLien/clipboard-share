export interface RateLimitConfig {
  capacity: number;
  refillPerSecond: number;
}

interface Bucket {
  tokens: number;
  lastRefillMs: number;
}

/**
 * 輕量記憶體內 Token Bucket 速率限制器。
 * 用於 Durable Object 內控制每個 peer 的訊息頻率，以及每個 IP 的連線建立頻率。
 */
export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly capacity: number;
  private readonly refillPerSecond: number;

  constructor(config: RateLimitConfig) {
    this.capacity = config.capacity;
    this.refillPerSecond = config.refillPerSecond;
  }

  consume(key: string, nowMs = Date.now(), cost = 1): boolean {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, lastRefillMs: nowMs };
      this.buckets.set(key, bucket);
    } else if (nowMs > bucket.lastRefillMs) {
      const elapsedSec = (nowMs - bucket.lastRefillMs) / 1000;
      bucket.tokens = Math.min(
        this.capacity,
        bucket.tokens + elapsedSec * this.refillPerSecond
      );
      bucket.lastRefillMs = nowMs;
    }

    if (bucket.tokens < cost) {
      return false;
    }
    bucket.tokens -= cost;
    this.pruneIfNeeded(nowMs);
    return true;
  }

  delete(key: string): void {
    this.buckets.delete(key);
  }

  clear(): void {
    this.buckets.clear();
  }

  private pruneIfNeeded(nowMs: number): void {
    if (this.buckets.size <= 128) return;
    const staleThresholdMs = (this.capacity / this.refillPerSecond) * 1000 * 2;
    for (const [k, b] of this.buckets) {
      if (nowMs - b.lastRefillMs > staleThresholdMs) {
        this.buckets.delete(k);
      }
    }
  }
}
