import { Controller } from "@nestjs/common";
import { StudyAssistantService } from "study-assistant/services/study-assistant.service";

@Controller({
    path: 'study-assistant',
    version: '1'
})
export class StudyAssistantController{
    constructor(private readonly studyAssistantService: StudyAssistantService){}
    
}