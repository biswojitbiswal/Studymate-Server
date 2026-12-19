import { StudyAssistantService } from './study-assistant.service';

describe('StudyAssistantService student context', () => {
  const user = { id: 'authenticated-id', role: 'STUDENT' as const };
  let prisma: any;
  let ai: any;
  let service: StudyAssistantService;
  beforeEach(() => {
    prisma = {
      student: {
        findUnique: jest.fn().mockResolvedValue({
          level: { name: 'Class 10' },
          board: { name: 'CBSE' },
          preferredLanguage: { name: 'Hindi' },
          goals: ['Prepare for exams'],
          studentSubjects: [{ subject: { name: 'Mathematics' } }],
          email: 'private@example.com',
          phone: 'private-phone',
        }),
      },
    };
    ai = { generateText: jest.fn().mockResolvedValue({ content: 'Example' }) };
    service = new StudyAssistantService(ai, prisma, {} as any);
  });

  it('uses authenticated identity and sends only educational fields with one current message', async () => {
    await service.chat(
      { message: 'Explain equations', requestId: 'key' },
      user,
    );
    expect(prisma.student.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: user.id } }),
    );
    const [request, context] = ai.generateText.mock.calls[0];
    expect(request.messages).toHaveLength(1);
    expect(request.messages[0].role).toBe('user');
    expect(JSON.parse(request.messages[0].content)).toEqual({
      question: 'Explain equations',
      studentLearningProfile: {
        audience: 'student',
        academicLevel: 'Class 10',
        board: 'CBSE',
        preferredLanguage: 'Hindi',
        subjects: ['Mathematics'],
        goals: ['Prepare for exams'],
      },
    });
    expect(JSON.stringify(request)).not.toContain('private@example.com');
    expect(JSON.stringify(request)).not.toContain('private-phone');
    expect(JSON.stringify(request)).not.toContain(user.id);
    expect(request.systemInstruction).not.toContain('Prepare for exams');
    expect(context).toEqual({
      userId: user.id,
      role: 'STUDENT',
      feature: 'STUDY_ASSISTANT',
      requestId: 'key',
      idempotencyInput: 'Explain equations',
    });
  });

  it('allows a student with no profile and creates a server request ID', async () => {
    prisma.student.findUnique.mockResolvedValue(null);
    await service.chat({ message: 'Explain equations' }, user);
    const [request, context] = ai.generateText.mock.calls[0];
    expect(
      JSON.parse(request.messages[0].content).studentLearningProfile
        .academicLevel,
    ).toBeNull();
    expect(context.requestId).toMatch(/^[a-f0-9-]{36}$/);
  });

  it('rejects a non-student before querying or generating', async () => {
    await expect(
      service.chat(
        { message: 'Explain equations' },
        { ...user, role: 'TUTOR' },
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(prisma.student.findUnique).not.toHaveBeenCalled();
    expect(ai.generateText).not.toHaveBeenCalled();
  });
});
