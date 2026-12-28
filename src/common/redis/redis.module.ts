import { Module, Global } from '@nestjs/common';
import { RedisService } from './redis.service';
import { Redis } from 'ioredis';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { RedisController } from './redis.controller';

@Global()
@Module({
  imports: [ConfigModule],
  controllers: [RedisController],
  providers: [
    {
      provide: 'REDIS_CLIENT',
      useFactory: async (configService: ConfigService) => {
        const redis = new Redis({
          host: configService.get<string>('REDIS_HOST', 'localhost'),
          port: configService.get<number>('REDIS_PORT', 6379),
          password: configService.get<string>('REDIS_PASSWORD', ''),
          db: configService.get<number>('REDIS_DB', 0),
          // Fail fast when Redis is unavailable instead of hanging every request
          // that touches the cache. Without this, commands are queued offline and
          // retried for ~30s while Redis is down, turning a cache miss into a
          // request timeout/500. With enableOfflineQueue=false, commands reject
          // immediately while disconnected so callers fall back to the DB.
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 5000,
          // Keep trying to reconnect in the background (capped) so caching resumes
          // automatically once Redis comes back up.
          retryStrategy: (times) => Math.min(times * 500, 5000),
        });

        // ioredis emits 'error' on every failed (re)connect attempt. Without a
        // listener these become noisy unhandled-error events. Log at most once
        // per 30s so a down Redis doesn't flood the console.
        let lastErrLogged = 0;
        redis.on('error', (err) => {
          const now = Date.now();
          if (now - lastErrLogged > 30000) {
            lastErrLogged = now;
            console.warn(
              `[Redis] unavailable, caching disabled until reconnect: ${err.message}`,
            );
          }
        });

        // 76 service meng-inject 'REDIS_CLIENT' dan MENGETIKNYA sebagai
        // RedisService, padahal isinya ioredis mentah: hanya RedisService yang
        // menelan error, sedangkan di sini `set()` MELEMPAR saat Redis mati
        // (enableOfflineQueue: false di atas) — dan karena dipanggil di dalam
        // transaksi create/update, SIMPAN yang sudah berhasil ikut di-rollback.
        // Niat konfigurasi di atas ("callers fall back to the DB") dipenuhi di
        // SINI, satu tempat, bukan 76 try/catch yang harus diingat satu-satu.
        const perintahCache: Record<string, unknown> = {
          get: null,
          set: null,
          setex: null,
          del: 0,
          exists: 0,
          expire: 0,
          mget: [],
          keys: [],
        };

        return new Proxy(redis, {
          get(target, prop, receiver) {
            const asli = Reflect.get(target, prop, receiver);
            if (typeof asli !== 'function') return asli;
            if (typeof prop !== 'string' || !(prop in perintahCache)) {
              return asli.bind(target);
            }
            return async (...args: unknown[]) => {
              try {
                return await (
                  asli as (...a: unknown[]) => Promise<unknown>
                ).apply(target, args);
              } catch (error) {
                console.warn(
                  `[Redis] perintah ${prop} dilewati: ${(error as Error).message}`,
                );
                return perintahCache[prop];
              }
            };
          },
        });
      },
      inject: [ConfigService],
    },
    RedisService,
  ],
  exports: [RedisService, 'REDIS_CLIENT'],
})
export class RedisModule {}
