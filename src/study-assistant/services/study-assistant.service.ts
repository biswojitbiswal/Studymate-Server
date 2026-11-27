import { Injectable } from "@nestjs/common";
import { AiService } from "ai/application/ai.service";

@Injectable()
export class StudyAssistantService{
    constructor(
        private readonly aiService: AiService
    ) {}

    
}