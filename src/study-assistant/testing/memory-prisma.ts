// Transactional in-memory fixture for service/HTTP tests. It exercises the real
// application flow without connecting to the configured database or Gemini.
export function memoryPrisma() {
  const students = [
    {
      id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      role: 'STUDENT',
      isActive: true,
      signupIntent: 'STUDENT',
    },
    {
      id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
      role: 'STUDENT',
      isActive: true,
      signupIntent: 'STUDENT',
    },
    {
      id: 'cccccccccccccccccccccccc',
      role: 'TUTOR',
      isActive: true,
      signupIntent: 'TUTOR',
    },
  ];
  const initial = () => ({
    user: structuredClone(students),
    student: students
      .slice(0, 2)
      .map((user) => ({
        userId: user.id,
        level: { name: 'Class 10' },
        board: { name: 'CBSE' },
        preferredLanguage: { name: 'English' },
        goals: ['Learn algebra'],
        studentSubjects: [{ subject: { name: 'Mathematics' } }],
      })),
    aIUsageLimit: [
      {
        role: 'STUDENT',
        isEnabled: true,
        maxInputCharacters: 20000,
        maxInputTokens: 6000,
        maxOutputTokens: 1000,
        dailyTokenLimit: 100000,
        maxRequestsPerMinute: 100,
      },
    ],
    aIConversation: [],
    aIMessage: [],
    aIExecution: [],
    aiUsageLog: [],
    aiUsageDaily: [],
  });
  let state: any = initial();
  let counter = 0;
  let queue = Promise.resolve();
  const failures: Record<string, number> = {};
  const modelDefaults: Record<string, any> = {
    aIConversation: {
      nextSequence: 0,
      deletedAt: null,
      activeRequestId: null,
      activeUntil: null,
    },
    aIMessage: {
      sequence: 0,
      status: 'COMPLETED',
      requestId: null,
      failureStatus: null,
    },
    aIExecution: {
      status: 'STARTED',
      attempts: 0,
      response: null,
      failureStatus: null,
    },
    aiUsageDaily: {
      totalToken: 0,
      inputToken: 0,
      outputToken: 0,
      thoughtsTokens: 0,
      totalRequests: 0,
      reservedTokens: 0,
      unpricedRequests: 0,
      estimatedCost: 0,
      windowRequests: 0,
      requestWindow: null,
    },
  };
  const related = (row: any, field: string) =>
    field === 'conversation'
      ? state.aIConversation.find((item: any) => item.id === row.conversationId)
      : field === 'execution'
        ? state.aIExecution.find((item: any) => item.id === row.executionId)
        : row[field];
  const equal = (left: any, right: any) =>
    left instanceof Date && right instanceof Date
      ? +left === +right
      : left === right;
  function matches(row: any, where: any = {}): boolean {
    return Object.entries(where).every(([key, condition]: [string, any]) => {
      if (key === 'OR')
        return condition.some((item: any) => matches(row, item));
      if (key === 'AND')
        return (Array.isArray(condition) ? condition : [condition]).every(
          (item: any) => matches(row, item),
        );
      const value = related(row, key);
      if (
        condition &&
        typeof condition === 'object' &&
        !(condition instanceof Date)
      ) {
        if ('is' in condition) return !!value && matches(value, condition.is);
        if ('in' in condition) return condition.in.includes(value);
        if ('not' in condition) return !equal(value, condition.not);
        if ('isSet' in condition)
          return (value !== undefined) === condition.isSet;
        if ('lt' in condition) return value < condition.lt;
        if ('lte' in condition) return value <= condition.lte;
        if ('gt' in condition) return value > condition.gt;
        if ('equals' in condition) return equal(value, condition.equals);
        // Compound unique keys such as userId_requestId and userId_date.
        return matches(row, condition);
      }
      return equal(value, condition);
    });
  }
  function project(row: any, query: any = {}) {
    if (!row) return null;
    let result = { ...row };
    if (query.select) {
      result = {};
      for (const [key, selected] of Object.entries(query.select)) {
        if (!selected) continue;
        result[key] =
          key === '_count'
            ? {
                messages: state.aIMessage.filter(
                  (item: any) => item.conversationId === row.id,
                ).length,
              }
            : row[key];
      }
    }
    if (query.include?.conversation)
      result.conversation = related(row, 'conversation');
    return structuredClone(result);
  }
  const checkFailure = (model: string, method: string) => {
    const key = `${model}.${method}`;
    if (failures[key]) {
      failures[key]--;
      throw new Error('Simulated persistence failure');
    }
  };
  function update(row: any, data: any) {
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined) continue;
      if (value && typeof value === 'object' && 'increment' in value)
        row[key] = (row[key] ?? 0) + (value as any).increment;
      else if (value && typeof value === 'object' && 'decrement' in value)
        row[key] = (row[key] ?? 0) - (value as any).decrement;
      else row[key] = value;
    }
    row.updatedAt = data.updatedAt ?? new Date();
    return row;
  }
  const prisma: any = {};
  for (const model of Object.keys(state)) {
    const find = (query: any) =>
      state[model].find((row: any) => matches(row, query.where));
    prisma[model] = {
      findFirst: jest.fn(async (query = {}) => project(find(query), query)),
      findUnique: jest.fn(async (query) => project(find(query), query)),
      findUniqueOrThrow: jest.fn(async (query) => {
        const row = find(query);
        if (!row) throw new Error('Not found');
        return project(row, query);
      }),
      findMany: jest.fn(async (query: any = {}) => {
        let rows = state[model].filter((row: any) => matches(row, query.where));
        const order = query.orderBy
          ? Array.isArray(query.orderBy)
            ? query.orderBy
            : [query.orderBy]
          : [];
        rows = rows.slice().sort((left: any, right: any) => {
          for (const entry of order) {
            const [key, direction] = Object.entries(entry)[0];
            if (equal(left[key], right[key])) continue;
            return (
              (left[key] < right[key] ? -1 : 1) *
              (direction === 'desc' ? -1 : 1)
            );
          }
          return 0;
        });
        if (query.cursor)
          rows = rows.slice(
            Math.max(
              0,
              rows.findIndex((row: any) => row.id === query.cursor.id),
            ),
          );
        if (query.skip) rows = rows.slice(query.skip);
        if (query.take !== undefined) rows = rows.slice(0, query.take);
        return rows.map((row: any) => project(row, query));
      }),
      count: jest.fn(
        async (query = {}) =>
          state[model].filter((row: any) => matches(row, query.where)).length,
      ),
      create: jest.fn(async (query) => {
        checkFailure(model, 'create');
        const row = update(
          {
            id: (++counter).toString(16).padStart(24, '0'),
            createdAt: new Date(),
            ...modelDefaults[model],
          },
          query.data,
        );
        state[model].push(row);
        return project(row, query);
      }),
      update: jest.fn(async (query) => {
        checkFailure(model, 'update');
        const row = find(query);
        if (!row) throw new Error('Not found');
        return project(update(row, query.data), query);
      }),
      updateMany: jest.fn(async (query) => {
        checkFailure(model, 'updateMany');
        const rows = state[model].filter((row: any) =>
          matches(row, query.where),
        );
        rows.forEach((row: any) => update(row, query.data));
        return { count: rows.length };
      }),
      upsert: jest.fn(async (query) => {
        const row = find(query);
        if (row) return project(update(row, query.update), query);
        return prisma[model].create({ data: query.create });
      }),
    };
  }
  prisma.$transaction = jest.fn((operation) => {
    const result = queue.then(async () => {
      const snapshot = structuredClone(state);
      try {
        return await operation(prisma);
      } catch (error) {
        state = snapshot;
        throw error;
      }
    });
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  });
  return {
    prisma,
    state: () => state,
    users: students,
    failNext: (key: string, count = 1) => {
      failures[key] = count;
    },
    reset: () => {
      state = initial();
      counter = 0;
      for (const key of Object.keys(failures)) delete failures[key];
    },
  };
}
