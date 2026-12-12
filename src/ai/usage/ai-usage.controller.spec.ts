import { Module, ValidationPipe, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import * as jwt from 'jsonwebtoken';
import { PrismaService } from '../../prisma/prisma.service';
import { AllExceptionFilter } from '../../common/filters/all-exception.filter';
import { AIUsageController } from './ai-usage.controller';
import { AIUsageService } from './ai-usage.service';
import { AIExecutionService } from './ai-execution.service';
import { AIUsageLimitService } from './limits/ai-usage-limit.service';
import { StudyAssistantController } from '../../study-assistant/controllers/study-assistant.controller';
import { StudyAssistantService } from '../../study-assistant/services/study-assistant.service';

// Real routing, authentication, authorization and DTO validation; downstream
// services are isolated so this suite never connects to Gemini or MongoDB.
describe('AI HTTP access and validation', () => {
  let app: NestExpressApplication;
  const secret = 'isolated-test-secret';
  const users = {
    student: { id: 'student', role: 'STUDENT', isActive: true },
    tutor: { id: 'tutor', role: 'TUTOR', isActive: true },
    admin: { id: 'admin', role: 'ADMIN', isActive: true },
  };
  const token = (id: string) => jwt.sign({ id, role: 'ADMIN' }, secret); // forged role claim must be ignored
  const assistant = { chat: jest.fn(async (dto, user) => ({ dto, user })) };
  const usage = {
    getUsageSummary: jest.fn(async (userId, role) => ({ userId, role })),
  };
  const limits = { findByRole: jest.fn(), create: jest.fn(async (dto) => dto) };
  const executions = {
    getPendingAccounting: jest.fn(async () => []),
    reconcile: jest.fn(),
  };

  beforeAll(async () => {
    @Module({
      controllers: [AIUsageController, StudyAssistantController],
      providers: [
        {
          provide: PrismaService,
          useValue: {
            user: { findUnique: async ({ where }) => users[where.id] },
          },
        },
        { provide: ConfigService, useValue: { get: () => secret } },
        { provide: StudyAssistantService, useValue: assistant },
        { provide: AIUsageService, useValue: usage },
        { provide: AIUsageLimitService, useValue: limits },
        { provide: AIExecutionService, useValue: executions },
      ],
    })
    class TestModule {}
    app = await NestFactory.create<NestExpressApplication>(TestModule, {
      logger: false,
    });
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.useGlobalFilters(new AllExceptionFilter());
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => jest.clearAllMocks());

  it('rejects unauthenticated AI requests', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/study-assistant/chat')
      .send({ message: 'Question' })
      .expect(401);
    expect(assistant.chat).not.toHaveBeenCalled();
  });
  it('passes the current authenticated student and strips spoofed identity from the body', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/study-assistant/chat')
      .set('Authorization', `Bearer ${token('student')}`)
      .send({
        message: '  Explain equations  ',
        userId: 'another-user',
        role: 'ADMIN',
      })
      .expect(201);
    expect(assistant.chat).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Explain equations' }),
      users.student,
    );
    expect(assistant.chat.mock.calls[0][0]).not.toHaveProperty('userId');
    expect(assistant.chat.mock.calls[0][0]).not.toHaveProperty('role');
  });
  it('restricts the assistant to students', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/study-assistant/chat')
      .set('Authorization', `Bearer ${token('tutor')}`)
      .send({ message: 'Question' })
      .expect(403);
    expect(assistant.chat).not.toHaveBeenCalled();
  });
  it('rejects an empty question and invalid request ID', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/study-assistant/chat')
      .set('Authorization', `Bearer ${token('student')}`)
      .send({ message: '   ' })
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/v1/study-assistant/chat')
      .set('Authorization', `Bearer ${token('student')}`)
      .send({ message: 'Question', requestId: 'not-a-uuid' })
      .expect(400);
  });
  it('returns usage for the authenticated user only', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/ai-usage/me?userId=another-user')
      .set('Authorization', `Bearer ${token('student')}`)
      .expect(200)
      .expect({ userId: 'student', role: 'STUDENT' });
  });
  it('does not trust an ADMIN claim in a student token on accounting routes', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/ai-usage/accounting/pending')
      .set('Authorization', `Bearer ${token('student')}`)
      .expect(403);
    expect(executions.getPendingAccounting).not.toHaveBeenCalled();
  });
  it('allows administrators to review pending accounting', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/ai-usage/accounting/pending')
      .set('Authorization', `Bearer ${token('admin')}`)
      .expect(200);
    expect(executions.getPendingAccounting).toHaveBeenCalledTimes(1);
  });
  it('rejects an invalid role parameter before policy lookup', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/ai-usage/limits/invalid')
      .set('Authorization', `Bearer ${token('admin')}`)
      .expect(400);
    expect(limits.findByRole).not.toHaveBeenCalled();
  });
  it('rejects inconsistent reconciliation totals', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/ai-usage/accounting/507f1f77bcf86cd799439011/reconcile')
      .set('Authorization', `Bearer ${token('admin')}`)
      .send({
        inputTokens: 100,
        outputTokens: 100,
        thoughtsTokens: 0,
        totalTokens: 1,
      })
      .expect(400);
    expect(executions.reconcile).not.toHaveBeenCalled();
  });
});
