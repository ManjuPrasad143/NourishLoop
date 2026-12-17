import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { DonationsModule } from './donations/donations.module';
import { AdminModule } from './admin/admin.module';
import { User } from './auth/entities/user.entity';
import { Donation } from './donations/entities/donation.entity';
import { SupportTicket } from './admin/entities/support-ticket.entity';
import { FlaggedDonation } from './admin/entities/flagged-donation.entity';
import { CacheModule } from '@nestjs/cache-manager';
import { ScheduleModule } from '@nestjs/schedule';
import { createKeyv } from '@keyv/redis';
import { EventsModule } from './events/events.module';
import { ExpiryModule } from './expiry/expiry.module';
import { FeedbackModule } from './feedback/feedback.module';
import { DonationFeedback } from './feedback/entities/donation-feedback.entity';
import { NotificationsModule } from './notifications/notifications.module';
import { UserNotification } from './notifications/entities/user-notification.entity';

const logger = new Logger('AppModule');

@Module({
  imports: [
    // 1. Load .env variables
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['../.env', '.env'] }),

    CacheModule.registerAsync<Record<string, unknown>>({
      isGlobal: true,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const redisUrl = configService.get<string>('REDIS_URL');
        const redisHost = configService.get<string>('REDIS_HOST');
        if (
          !redisUrl &&
          !redisHost &&
          configService.get<string>('NODE_ENV') === 'production'
        ) {
          logger.warn('REDIS_URL is unset; using an in-memory cache.');
          return { ttl: 30_000 };
        }

        const configuredRedisHost = redisHost || 'redis';
        const redisPort = parseInt(
          configService.get<string>('REDIS_PORT') || '6379',
          10,
        );
        const redisUsername = configService.get<string>('REDIS_USERNAME');
        const redisPassword = configService.get<string>('REDIS_PASSWORD');
        const redisTlsEnabled =
          (configService.get<string>('REDIS_TLS') || 'false') === 'true';

        const encodedUsername = redisUsername
          ? encodeURIComponent(redisUsername)
          : '';
        const encodedPassword = redisPassword
          ? encodeURIComponent(redisPassword)
          : '';
        const authSegment =
          encodedUsername || encodedPassword
            ? `${encodedUsername}:${encodedPassword}@`
            : '';

        const computedRedisUrl =
          redisUrl ||
          `${redisTlsEnabled ? 'rediss' : 'redis'}://${authSegment}${configuredRedisHost}:${redisPort}`;

        return {
          stores: [createKeyv(computedRedisUrl)],
          ttl: 30_000,
        };
      },
    }),

    // 2. Enable Cron Jobs
    ScheduleModule.forRoot(),

    // 3. Connect to Postgres (using variables from docker-compose)
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const dbSslEnabled =
          (configService.get<string>('DB_SSL') || 'false') === 'true';
        const databaseUrl = configService.get<string>('DATABASE_URL');

        return {
          type: 'postgres' as const,
          ...(databaseUrl
            ? { url: databaseUrl }
            : {
                host: configService.get<string>('DATABASE_HOST') || 'postgres',
                port: parseInt(
                  configService.get<string>('DATABASE_PORT') || '5432',
                  10,
                ),
                username:
                  configService.get<string>('POSTGRES_USER') || 'postgres',
                password:
                  configService.get<string>('POSTGRES_PASSWORD') || 'postgres',
                database:
                  configService.get<string>('POSTGRES_DB') || 'surplus_db',
              }),
          entities: [
            User,
            Donation,
            SupportTicket,
            FlaggedDonation,
            DonationFeedback,
            UserNotification,
          ],
          synchronize: true,
          retryAttempts: 3,
          retryDelay: 3000,
          ssl: dbSslEnabled ? { rejectUnauthorized: false } : false,
        };
      },
    }),

    AuthModule,
    DonationsModule,
    AdminModule,
    EventsModule,
    ExpiryModule,
    FeedbackModule,
    NotificationsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
