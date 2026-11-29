import { Injectable } from "@nestjs/common";
import { AiService } from "ai/application/ai.service";
import { StudyAssistantDto } from "study-assistant/dtos/study-assistant.dto";
import { STUDY_ASSISTANT_SYSTEM_PROMPT } from "study-assistant/prompts/study-assistant.prompt";

@Injectable()
export class StudyAssistantService {
    constructor(
        private readonly aiService: AiService
    ) { }

    async chat(dto: StudyAssistantDto) {
        const response = await this.aiService.generateText({
            messages: [
                {
                    role: 'user',
                    content: dto.message,
                }
            ],
            systemInstruction: STUDY_ASSISTANT_SYSTEM_PROMPT,
            temprate: 0.7,
            maxOutputTokens: 1000,
        })

        return response;
    }
}