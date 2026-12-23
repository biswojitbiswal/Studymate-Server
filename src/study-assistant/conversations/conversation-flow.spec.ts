import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import * as jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { StudyAssistantModule } from '../study-assistant.module';
import { PrismaService } from '../../prisma/prisma.service';
import { AI_PROVIDER } from '../../ai/ai.constant';
import { GeminiProvider } from '../../ai/providers/gemini/gemini.provider';
import { AIMessagesService } from '../messages/ai-messages.service';
import { AIExecutionService } from '../../ai/usage/ai-execution.service';
import { ResponseInterceptor } from '../../common/interceptors/response.interceptor';
import { AllExceptionFilter } from '../../common/filters/all-exception.filter';
import type { AddressInfo } from 'node:net';
import { memoryPrisma } from '../testing/memory-prisma';

jest.mock('@google/genai', () => ({ GoogleGenAI: jest.fn() }));

describe('Conversation APIs and complete assistant flow', () => {
  const store = memoryPrisma();
  const secret = 'conversation-test-secret';
  const provider = {
    provider: 'gemini',
    model: 'test',
    countTokens: jest.fn(),
    generateText: jest.fn(),
    generateTextStream: jest.fn(),
  };
  let app: NestExpressApplication;
  let messages: AIMessagesService;
  const owner = store.users[0].id;
  const other = store.users[1].id;
  const auth = (id = owner) => `Bearer ${jwt.sign({ id }, secret)}`;
  const path = '/api/v1/study-assistant/conversations';
  const create = async (title = 'Algebra', user = owner) => {
    const result = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', auth(user))
      .send({ title })
      .expect(201);
    return result.body.data;
  };
  const send = (
    id: string,
    question: string,
    requestId = randomUUID(),
    user = owner,
  ) =>
    request(app.getHttpServer())
      .post(`${path}/${id}/messages`)
      .set('Authorization', auth(user))
      .send({ message: question, requestId });

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ JWT_SECRET: secret })],
        }),
        StudyAssistantModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(store.prisma)
      .overrideProvider(GeminiProvider)
      .useValue(provider)
      .overrideProvider(AI_PROVIDER)
      .useValue(provider)
      .compile();
    app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    app.useGlobalInterceptors(new ResponseInterceptor());
    app.useGlobalFilters(new AllExceptionFilter());
    await app.listen(0, '127.0.0.1');
    messages = module.get(AIMessagesService);
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    store.reset();
    jest.clearAllMocks();
    provider.countTokens.mockResolvedValue(100);
    provider.generateText.mockImplementation(async (input) => ({
      content: `Answer: ${JSON.parse(input.messages.at(-1).content).question}`,
      provider: 'gemini',
      model: 'test',
      outcome: 'success',
      usage: {
        inputTokens: 100,
        outputTokens: 50,
        thoughtsTokens: 0,
        totalTokens: 150,
      },
    }));
    provider.generateTextStream.mockImplementation(async (input, onDelta) => {
      const result = await provider.generateText(input);
      onDelta(result.content);
      return result;
    });
  });

  const streamURL = (id: string) =>
    `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}${path}/${id}/messages/stream`;
  const streamingFetch = (id: string, requestId: string) =>
    fetch(streamURL(id), {
      method: 'POST',
      headers: { Authorization: auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Explain scope', requestId }),
    });

  it('delivers deltas before completion, saves/settles once, and replays the saved answer', async () => {
    const conversation = await create();
    const requestId = randomUUID();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.generateTextStream.mockImplementation(async (input, onDelta) => {
      onDelta('Visible partial');
      await gate;
      return provider.generateText(input);
    });
    const response = await streamingFetch(conversation.id, requestId);
    const reader = response.body!.getReader();
    let text = '';
    try {
      while (!text.includes('event: delta')) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error(`Stream ended before delta: ${text}`);
        text += new TextDecoder().decode(chunk.value);
      }
      expect(store.state().aIMessage[1].status).toBe('PENDING');
      release();
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += new TextDecoder().decode(chunk.value);
      }
      expect(text).toContain('event: complete');
      expect(store.state().aIMessage[1]).toMatchObject({
        status: 'COMPLETED',
        content: 'Answer: Explain scope',
      });
      expect(store.state().aiUsageDaily[0]).toMatchObject({
        totalToken: 150,
        reservedTokens: 0,
      });
      expect(
        await (await streamingFetch(conversation.id, requestId)).text(),
      ).toContain('event: complete');
      expect(provider.generateTextStream).toHaveBeenCalledTimes(1);
      expect(store.state().aIMessage).toHaveLength(2);
      expect(store.state().aiUsageLog).toHaveLength(1);
    } finally {
      release();
      await reader.cancel();
    }
  });

  it('keeps an interrupted provider stream uncertain and reserved without automatically generating again', async () => {
    const conversation = await create();
    const requestId = randomUUID();
    provider.generateTextStream.mockImplementation(async (_input, onDelta) => {
      onDelta('Partial');
      throw new Error('network interruption');
    });
    const response = await streamingFetch(conversation.id, requestId);
    expect(await response.text()).toContain('event: error');
    expect(store.state().aIExecution[0].status).toBe('UNKNOWN');
    expect(store.state().aIMessage[1].status).toBe('UNKNOWN');
    expect(store.state().aiUsageLog[0].status).toBe('UNKNOWN');
    expect(store.state().aiUsageDaily[0].reservedTokens).toBeGreaterThan(0);
    expect((await streamingFetch(conversation.id, requestId)).status).toBe(503);
    expect(provider.generateTextStream).toHaveBeenCalledTimes(1);
  });

  it('finishes persistence after a browser disconnect and recovers through the same request ID', async () => {
    const conversation = await create();
    const requestId = randomUUID();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.generateTextStream.mockImplementation(async (input, onDelta) => {
      onDelta('Partial');
      await gate;
      onDelta(' remaining');
      return provider.generateText(input);
    });
    const response = await streamingFetch(conversation.id, requestId);
    const reader = response.body!.getReader();
    try {
      let seen = '';
      while (!seen.includes('event: delta')) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error(`Stream ended before delta: ${seen}`);
        seen += new TextDecoder().decode(chunk.value);
      }
      await reader.cancel();
    } finally {
      release();
    }
    for (
      let i = 0;
      i < 100 && store.state().aIMessage[1].status !== 'COMPLETED';
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(store.state().aIMessage[1].status).toBe('COMPLETED');
    expect(
      await (await streamingFetch(conversation.id, requestId)).text(),
    ).toContain('event: complete');
    expect(provider.generateTextStream).toHaveBeenCalledTimes(1);
    expect(store.state().aiUsageDaily[0].totalToken).toBe(150);
  });

  it('enforces streaming ownership and quota before generation', async () => {
    const conversation = await create('Private', other);
    expect((await streamingFetch(conversation.id, randomUUID())).status).toBe(
      404,
    );
    const owned = await create();
    store.state().aIUsageLimit[0].dailyTokenLimit = 1;
    const response = await streamingFetch(owned.id, randomUUID());
    expect(await response.text()).toContain('"status":429');
    expect(provider.generateTextStream).not.toHaveBeenCalled();
    expect(provider.countTokens).not.toHaveBeenCalled();
  });

  it('creates, lists, renames, and soft-deletes owned conversations', async () => {
    const conversation = await create();
    expect(conversation.title).toBe('Algebra');
    expect(conversation.activeRequestId).toBeUndefined();
    await request(app.getHttpServer())
      .get(path)
      .set('Authorization', auth())
      .expect(200)
      .expect((res) => expect(res.body.data.data).toHaveLength(1));
    await request(app.getHttpServer())
      .patch(`${path}/${conversation.id}`)
      .set('Authorization', auth())
      .send({ title: '  Revision  ' })
      .expect(200)
      .expect((res) => expect(res.body.data.title).toBe('Revision'));
    await request(app.getHttpServer())
      .delete(`${path}/${conversation.id}`)
      .set('Authorization', auth())
      .expect(200);
    await request(app.getHttpServer())
      .get(`${path}/${conversation.id}`)
      .set('Authorization', auth())
      .expect(404);
    expect(store.state().aIConversation).toHaveLength(1);
    expect(store.state().aIConversation[0].deletedAt).toBeInstanceOf(Date);
  });

  it('enforces authentication, student role, IDs and body validation', async () => {
    await request(app.getHttpServer()).post(path).send({}).expect(401);
    await request(app.getHttpServer())
      .post(path)
      .set('Authorization', auth(store.users[2].id))
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .post(path)
      .set('Authorization', auth())
      .send({ title: '  ' })
      .expect(400);
    await request(app.getHttpServer())
      .get(`${path}/bad-id`)
      .set('Authorization', auth())
      .expect(400);
    const conversation = await create();
    await request(app.getHttpServer())
      .post(`${path}/${conversation.id}/messages`)
      .set('Authorization', auth())
      .send({ message: 'Question' })
      .expect(400);
    await send(conversation.id, ' ', randomUUID()).expect(400);
    await request(app.getHttpServer())
      .get(`${path}/${conversation.id}/messages?limit=101`)
      .set('Authorization', auth())
      .expect(400);
    expect(provider.generateText).not.toHaveBeenCalled();
  });

  it('hides another student’s conversations for every operation', async () => {
    const conversation = await create();
    for (const method of ['get', 'patch', 'delete'] as const) {
      const operation = request(app.getHttpServer())
        [method](`${path}/${conversation.id}`)
        .set('Authorization', auth(other));
      await (
        method === 'patch' ? operation.send({ title: 'Stolen' }) : operation
      ).expect(404);
    }
    await request(app.getHttpServer())
      .get(`${path}/${conversation.id}/messages`)
      .set('Authorization', auth(other))
      .expect(404);
    await send(conversation.id, 'Question', randomUUID(), other).expect(404);
    expect(provider.generateText).not.toHaveBeenCalled();
    expect(store.state().aIMessage).toHaveLength(0);
  });

  it('stores both messages, links usage, and sends completed history for a follow-up', async () => {
    const conversation = await create();
    const first = await send(conversation.id, 'Explain quadratics').expect(201);
    expect(first.body.data.userMessage).toMatchObject({
      role: 'USER',
      content: 'Explain quadratics',
      status: 'COMPLETED',
      sequence: 1,
    });
    expect(first.body.data.assistantMessage).toMatchObject({
      role: 'ASSISTANT',
      status: 'COMPLETED',
      sequence: 2,
    });
    expect(store.state().aIExecution[0]).toMatchObject({
      conversationId: conversation.id,
      messageId: first.body.data.assistantMessage.id,
    });
    expect(store.state().aiUsageLog[0]).toMatchObject({
      conversationId: conversation.id,
      messageId: first.body.data.assistantMessage.id,
    });
    await send(conversation.id, 'Explain that more simply').expect(201);
    const prompt = provider.generateText.mock.calls[1][0];
    expect(prompt.messages.slice(0, 2)).toEqual([
      { role: 'user', content: 'Explain quadratics' },
      { role: 'assistant', content: 'Answer: Explain quadratics' },
    ]);
    expect(JSON.parse(prompt.messages[2].content).question).toBe(
      'Explain that more simply',
    );
    expect(store.state().aIMessage).toHaveLength(4);
    expect(store.state().aiUsageDaily[0]).toMatchObject({
      totalToken: 300,
      reservedTokens: 0,
      totalRequests: 2,
    });
  });

  it('replays a duplicate without creating messages or spending tokens twice', async () => {
    const conversation = await create();
    const id = randomUUID();
    const first = await send(conversation.id, 'Question', id).expect(201);
    const second = await send(conversation.id, 'Question', id).expect(201);
    expect(second.body.data).toEqual(first.body.data);
    expect(provider.generateText).toHaveBeenCalledTimes(1);
    expect(store.state().aIMessage).toHaveLength(2);
    await send(conversation.id, 'Different question', id).expect(409);
    const another = await create('Another');
    await send(another.id, 'Question', id).expect(409);
    expect(store.state().aIMessage).toHaveLength(2);
  });

  it('rejects concurrent different questions and deletion while preserving the active turn', async () => {
    const conversation = await create();
    let release!: () => void;
    let started!: () => void;
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.generateText.mockImplementationOnce(async () => {
      started();
      await waiting;
      return {
        content: 'Answer',
        provider: 'gemini',
        model: 'test',
        outcome: 'success',
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          thoughtsTokens: 0,
          totalTokens: 150,
        },
      };
    });
    const firstId = randomUUID();
    const first = send(conversation.id, 'First', firstId).then((res) => res);
    try {
      await began;
      await send(conversation.id, 'Second').expect(409);
      await send(conversation.id, 'First', firstId).expect(409);
      await request(app.getHttpServer())
        .delete(`${path}/${conversation.id}`)
        .set('Authorization', auth())
        .expect(409);
      expect(store.state().aIConversation[0].activeRequestId).toBe(firstId);
    } finally {
      release();
    }
    expect((await first).status).toBe(201);
    expect(provider.generateText).toHaveBeenCalledTimes(1);
  });

  it('records quota rejection and excludes that failed question from later model history', async () => {
    const conversation = await create();
    store.state().aIUsageLimit[0].dailyTokenLimit = 1;
    await send(conversation.id, 'Rejected question').expect(429);
    expect(store.state().aIMessage.map((row) => row.status)).toEqual([
      'FAILED',
      'FAILED',
    ]);
    expect(store.state().aIConversation[0].activeRequestId).toBeNull();
    store.state().aIUsageLimit[0].dailyTokenLimit = 100000;
    await send(conversation.id, 'Allowed question').expect(201);
    expect(provider.generateText.mock.calls[0][0].messages).toHaveLength(1);
  });

  it('recovers message persistence failure from the execution without generating again', async () => {
    const conversation = await create();
    const id = randomUUID();
    // openTurn creates messages; the first message update is after generation.
    store.failNext('aIMessage.update');
    await send(conversation.id, 'Question', id).expect(503);
    expect(store.state().aIExecution[0].status).toBe('COMPLETED');
    expect(store.state().aIMessage[1].status).toBe('PENDING');
    await send(conversation.id, 'Question', id).expect(201);
    expect(store.state().aIMessage[1].status).toBe('COMPLETED');
    expect(provider.generateText).toHaveBeenCalledTimes(1);
    expect(store.state().aiUsageDaily[0].totalToken).toBe(150);
  });

  it('paginates messages without duplicates and rejects foreign cursors', async () => {
    const conversation = await create();
    await send(conversation.id, 'One').expect(201);
    await send(conversation.id, 'Two').expect(201);
    const first = await request(app.getHttpServer())
      .get(`${path}/${conversation.id}/messages?limit=2`)
      .set('Authorization', auth())
      .expect(200);
    const page = first.body.data;
    expect(page.data.map((row) => row.sequence)).toEqual([1, 2]);
    expect(page.meta.hasMore).toBe(true);
    const second = await request(app.getHttpServer())
      .get(
        `${path}/${conversation.id}/messages?limit=2&cursor=${page.meta.nextCursor}`,
      )
      .set('Authorization', auth())
      .expect(200);
    expect(second.body.data.data.map((row) => row.sequence)).toEqual([3, 4]);
    const foreign = await create('Private', other);
    await send(foreign.id, 'Private question', randomUUID(), other).expect(201);
    const foreignId = store.state().aIMessage.at(-1).id;
    await request(app.getHttpServer())
      .get(`${path}/${conversation.id}/messages?cursor=${foreignId}`)
      .set('Authorization', auth())
      .expect(404);
    await request(app.getHttpServer())
      .get(`${path}/${conversation.id}/messages/${foreignId}`)
      .set('Authorization', auth())
      .expect(404);
  });

  it('retains accounting but hides messages after conversation deletion', async () => {
    const conversation = await create();
    await send(conversation.id, 'One').expect(201);
    await request(app.getHttpServer())
      .delete(`${path}/${conversation.id}`)
      .set('Authorization', auth())
      .expect(200);
    await request(app.getHttpServer())
      .get(`${path}/${conversation.id}/messages`)
      .set('Authorization', auth())
      .expect(404);
    await send(conversation.id, 'Another').expect(404);
    expect(store.state().aIMessage).toHaveLength(2);
    expect(store.state().aiUsageLog).toHaveLength(1);
  });

  it('supports newest-first history with an older-message cursor', async () => {
    const conversation = await create();
    await send(conversation.id, 'One').expect(201);
    await send(conversation.id, 'Two').expect(201);
    const first = await request(app.getHttpServer())
      .get(`${path}/${conversation.id}/messages?limit=2&order=desc`)
      .set('Authorization', auth())
      .expect(200);
    expect(first.body.data.data.map((row) => row.sequence)).toEqual([4, 3]);
    const next = first.body.data.meta.nextCursor;
    const second = await request(app.getHttpServer())
      .get(
        `${path}/${conversation.id}/messages?limit=2&order=desc&cursor=${next}`,
      )
      .set('Authorization', auth())
      .expect(200);
    expect(second.body.data.data.map((row) => row.sequence)).toEqual([2, 1]);
    await request(app.getHttpServer())
      .get(`${path}/${conversation.id}/messages?order=invalid`)
      .set('Authorization', auth())
      .expect(400);
  });

  it('keeps the existing standalone chat endpoint stateless', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/study-assistant/chat')
      .set('Authorization', auth())
      .send({ message: 'Standalone question', requestId: randomUUID() })
      .expect(201);
    expect(store.state().aIMessage).toHaveLength(0);
    expect(store.state().aIConversation).toHaveLength(0);
    expect(provider.generateText).toHaveBeenCalledTimes(1);
  });

  it('handles simultaneous duplicate submissions before an execution exists', async () => {
    const conversation = await create();
    const id = randomUUID();
    const results = await Promise.all([
      send(conversation.id, 'Same question', id).then((res) => res),
      send(conversation.id, 'Same question', id).then((res) => res),
    ]);
    expect(results.some((res) => res.status === 201)).toBe(true);
    expect(results.every((res) => [201, 409].includes(res.status))).toBe(true);
    expect(provider.generateText).toHaveBeenCalledTimes(1);
    expect(store.state().aIMessage).toHaveLength(2);
    expect(store.state().aiUsageDaily[0].totalToken).toBe(150);
  });

  it('never attaches an answer to another conversation when the same requestId races', async () => {
    const first = await create('One');
    const second = await create('Two');
    const id = randomUUID();
    let arrivals = 0;
    let release!: () => void;
    const counted = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.countTokens.mockImplementation(async () => {
      if (++arrivals === 2) release();
      await counted;
      return 100;
    });
    const results = await Promise.all([
      send(first.id, 'First question', id).then((res) => res),
      send(second.id, 'Second question', id).then((res) => res),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    const completed = store
      .state()
      .aIMessage.filter((row) => row.status === 'COMPLETED');
    const failed = store
      .state()
      .aIMessage.filter((row) => row.status === 'FAILED');
    expect(completed).toHaveLength(2);
    expect(failed).toHaveLength(2);
    expect(failed.find((row) => row.role === 'ASSISTANT').content).toBe('');
    expect(
      store.state().aIConversation.every((row) => row.activeRequestId === null),
    ).toBe(true);
    expect(provider.generateText).toHaveBeenCalledTimes(1);
  });

  it('recovers saved answers through the background job without another provider call', async () => {
    const conversation = await create();
    store.failNext('aIMessage.update');
    await send(conversation.id, 'Question').expect(503);
    store.state().aIMessage[1].updatedAt = new Date(Date.now() - 61_000);
    await messages.recoverPendingMessages();
    expect(store.state().aIMessage[1]).toMatchObject({
      status: 'COMPLETED',
      content: 'Answer: Question',
    });
    expect(store.state().aIConversation[0].activeRequestId).toBeNull();
    expect(provider.generateText).toHaveBeenCalledTimes(1);
  });

  it('releases abandoned turns created before generation without spending tokens', async () => {
    const conversation = await create();
    await messages.openTurn(owner, conversation.id, {
      message: 'Abandoned',
      requestId: randomUUID(),
    });
    store.state().aIMessage[1].createdAt = new Date(Date.now() - 16 * 60_000);
    store.state().aIMessage[1].updatedAt = new Date(Date.now() - 16 * 60_000);
    await messages.recoverPendingMessages();
    expect(store.state().aIMessage.map((row) => row.status)).toEqual([
      'FAILED',
      'FAILED',
    ]);
    expect(store.state().aIConversation[0].activeRequestId).toBeNull();
    expect(provider.generateText).not.toHaveBeenCalled();
    await send(conversation.id, 'Next question').expect(201);
  });

  it('recovers UNKNOWN messages after accounting is reconciled', async () => {
    const conversation = await create();
    provider.generateText.mockResolvedValueOnce({
      content: 'Recoverable answer',
      provider: 'gemini',
      model: 'test',
      outcome: 'success',
    });
    await send(conversation.id, 'Question').expect(502);
    expect(store.state().aIMessage[1]).toMatchObject({
      status: 'UNKNOWN',
      content: '',
    });
    const executionService = app.get(AIExecutionService);
    await executionService.reconcile(store.state().aiUsageLog[0].id, {
      inputTokens: 100,
      outputTokens: 50,
      thoughtsTokens: 0,
      totalTokens: 150,
    });
    store.state().aIMessage[1].updatedAt = new Date(Date.now() - 61_000);
    await messages.recoverPendingMessages();
    expect(store.state().aIMessage[1]).toMatchObject({
      status: 'COMPLETED',
      content: 'Recoverable answer',
    });
    expect(provider.generateText).toHaveBeenCalledTimes(1);
  });

  it('returns a stable message cursor and conversation cursor scoped to the owner', async () => {
    await create('First');
    await create('Second');
    await create('Third');
    const first = await request(app.getHttpServer())
      .get(`${path}?limit=2`)
      .set('Authorization', auth())
      .expect(200);
    expect(first.body.data.data).toHaveLength(2);
    const next = first.body.data.meta.nextCursor;
    const second = await request(app.getHttpServer())
      .get(`${path}?limit=2&cursor=${next}`)
      .set('Authorization', auth())
      .expect(200);
    expect(second.body.data.data).toHaveLength(1);
    expect(
      new Set(
        [...first.body.data.data, ...second.body.data.data].map(
          (row) => row.id,
        ),
      ).size,
    ).toBe(3);
    const foreign = await create('Private', other);
    await request(app.getHttpServer())
      .get(`${path}?cursor=${foreign.id}`)
      .set('Authorization', auth())
      .expect(404);
  });

  it('loads only the last twenty completed exchanges before the current question', async () => {
    const conversation = await create();
    for (let index = 0; index < 21; index++) {
      const turn = await messages.openTurn(owner, conversation.id, {
        message: `Question ${index}`,
        requestId: randomUUID(),
      });
      await messages.completeTurn(turn, {
        content: `Answer ${index}`,
        provider: 'gemini',
        model: 'test',
        outcome: 'success',
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          thoughtsTokens: 0,
          totalTokens: 150,
        },
      });
    }
    const current = await messages.openTurn(owner, conversation.id, {
      message: 'Current question',
      requestId: randomUUID(),
    });
    const history = await messages.getContext(current);
    expect(history).toHaveLength(40);
    expect(history[0]).toEqual({ role: 'user', content: 'Question 1' });
    expect(history.at(-1)).toEqual({ role: 'assistant', content: 'Answer 20' });
    expect(
      history.some((message) => message.content === 'Current question'),
    ).toBe(false);
  });
});
