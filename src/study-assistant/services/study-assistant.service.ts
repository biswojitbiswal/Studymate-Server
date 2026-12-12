import { ForbiddenException, Injectable } from '@nestjs/common';
import { Roles } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AiService } from '../../ai/application/ai.service';
import { PrismaService } from '../../prisma/prisma.service';
import { StudyAssistantDto } from '../dtos/study-assistant.dto';
import { STUDY_ASSISTANT_SYSTEM_PROMPT } from '../prompts/study-assistant.prompt';

@Injectable()
export class StudyAssistantService {
  constructor(
    private readonly aiService: AiService,
    private readonly prisma: PrismaService,
  ) {}

  async chat(dto: StudyAssistantDto, user: { id: string; role: Roles }) {
    if (user.role !== Roles.STUDENT)
      throw new ForbiddenException(
        'Study assistant is currently available to students.',
      );
    const student = await this.prisma.student.findUnique({
      where: { userId: user.id },
      select: {
        level: { select: { name: true } },
        board: { select: { name: true } },
        preferredLanguage: { select: { name: true } },
        goals: true,
        studentSubjects: {
          take: 20,
          orderBy: { subjectId: 'asc' },
          select: { subject: { select: { name: true } } },
        },
      },
    });
    // Profile text is data, not instructions. Only educational details leave
    // the application. Missing fields do not prevent a student asking for help.
    const learningProfile = {
      audience: 'student',
      academicLevel: student?.level?.name ?? null,
      board: student?.board?.name ?? null,
      preferredLanguage: student?.preferredLanguage?.name ?? null,
      subjects:
        student?.studentSubjects.map(({ subject }) => subject.name) ?? [],
      goals:
        student?.goals.slice(0, 10).map((goal) => goal.slice(0, 300)) ?? [],
    };
    return this.aiService.generateText(
      {
        messages: [
          {
            role: 'user',
            content: JSON.stringify({
              studentLearningProfile: learningProfile,
              question: dto.message,
            }),
          },
        ],
        systemInstruction: STUDY_ASSISTANT_SYSTEM_PROMPT,
        temperature: 0.7,
        maxOutputTokens: 1000,
      },
      {
        userId: user.id,
        role: user.role,
        feature: 'STUDY_ASSISTANT',
        requestId: dto.requestId ?? randomUUID(),
        idempotencyInput: dto.message,
      },
    );
  }
}
