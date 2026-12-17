import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { validateEnv } from './config/env';

async function bootstrap() {
  // Check .env before Nest starts, so a mistake prints one clear message instead of a stack trace.
  try {
    process.loadEnvFile();
  } catch {
    // No .env file: fine inside Docker, where docker compose passes the variables.
  }
  validateEnv(process.env);
  const { AppModule } = await import('./app.module');

  // No HTTP server: Telegram long polling only needs outbound connections.
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['log', 'warn', 'error'] });
  app.enableShutdownHooks();
}

bootstrap().catch((err) => {
  new Logger('Friday').error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
