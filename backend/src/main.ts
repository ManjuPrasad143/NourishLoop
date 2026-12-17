import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { getRepositoryToken } from '@nestjs/typeorm';
import { User, UserRole } from './auth/entities/user.entity';
import * as bcrypt from 'bcrypt';
import { createCorsOriginValidator } from './common/cors-origin';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Enable CORS - Allow Frontend to connect
  app.enableCors({
    origin: createCorsOriginValidator(process.env.FRONTEND_URL),
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
  });

  // Enable automatic validation
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // SUPER ADMIN SEEDER START
  const userRepository = app.get(getRepositoryToken(User));

  const existingAdmin = await userRepository.findOne({
    where: { role: UserRole.ADMIN },
  });

  if (!existingAdmin) {
    const adminEmail = process.env.SUPER_ADMIN_EMAIL;
    const adminPassword = process.env.SUPER_ADMIN_PASSWORD;
    if (!adminEmail && !adminPassword) {
      console.warn(
        'Admin seeding skipped: configure SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD to create an admin account.',
      );
    } else if (!adminEmail || !adminPassword) {
      throw new Error(
        'SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD must both be configured to seed an admin account.',
      );
    } else {
      console.log('🌱 Seeding Super Admin account...');
      const hashedPassword = await bcrypt.hash(adminPassword, 10);

      await userRepository.save({
        name: 'System Admin',
        email: adminEmail,
        password: hashedPassword,
        phone: '0000000000',
        role: UserRole.ADMIN,
        isVerified: true,
      });
      console.log('✅ Super Admin seeded successfully!');
    }
  }
  // SUPER ADMIN SEEDER END

  // Setup Swagger Documentation
  const config = new DocumentBuilder()
    .setTitle('Food Redistribution API')
    .setDescription('API for connecting donors, NGOs, and volunteers')
    .setVersion('1.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api', app, document);

  const port = Number(process.env.PORT) || 3000;
  await app.listen(port);
  console.log(`🚀 Backend running on http://localhost:${port}`);
  console.log(`📚 Swagger docs at http://localhost:${port}/api`);
}
bootstrap();
