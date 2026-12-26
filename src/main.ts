import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { WsAdapter } from '@nestjs/platform-ws';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { apiReference } from '@scalar/nestjs-api-reference';
import { Logger, ValidationPipe } from '@nestjs/common';
import { envs } from './config';
import { json, urlencoded } from 'express';
import helmet from 'helmet';

async function bootstrap() {
  const logger = new Logger('Main');
  const app = await NestFactory.create(AppModule, {
    logger:
      envs.nodeEnv === 'production'
        ? ['log', 'warn', 'error']
        : ['log', 'warn', 'error', 'debug', 'verbose'],
  });
  app.getHttpAdapter().getInstance().set('trust proxy', 2);
  app.use(json({ limit: '100kb' }));
  app.use(urlencoded({ extended: true, limit: '100kb' }));
  app.setGlobalPrefix('api/v1');

  const allowedOrigins =
    envs.corsOrigins.length > 0
      ? envs.corsOrigins
      : envs.nodeEnv === 'production'
        ? ['https://biogestion.nhowt.com', 'https://api-biogestion.nhowt.com']
        : true;

  app.enableCors({
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-key'],
  });

  app.use(
    helmet({
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: [
            "'self'",
            "'unsafe-inline'",
            'https://cdn.jsdelivr.net',
            'https://cdn.scalar.com',
          ],
          styleSrc: [
            "'self'",
            "'unsafe-inline'",
            'https://cdn.jsdelivr.net',
            'https://fonts.googleapis.com',
            'https://cdn.scalar.com',
          ],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: [
            "'self'",
            'https://api-biogestion.nhowt.com',
            'wss://api-biogestion.nhowt.com',
          ],
          upgradeInsecureRequests: null,
        },
      },
    }),
  );

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  if (envs.nodeEnv !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('Granja')
      .setDescription('Sistema de sensores')
      .setVersion('0.1.5')
      .addTag('granja')
      .addBearerAuth()
      .addServer(`http://localhost:${envs.port}`, 'Local')
      .addServer('https://api-biogestion.nhowt.com', 'Producción')
      .build();

    const documentFactory = () => SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api-swagger', app, documentFactory);

    const document = documentFactory();
    app.use(
      '/docs',
      apiReference({
        spec: { content: document },
      }),
    );
  }

  app.useWebSocketAdapter(new WsAdapter(app));
  await app.listen(envs.port, '0.0.0.0');
  logger.log(`Backend running on port ${envs.port}`);
}
bootstrap();
