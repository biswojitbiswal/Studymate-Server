import { Body, Controller, Post, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { Roles } from "common/decorator/roles.decorator";
import { AuthGuard } from "common/guards/auth.guard";
import { RolesGuard } from "common/guards/roles.guard";
import { StudyAssistantDto } from "study-assistant/dtos/study-assistant.dto";
import { StudyAssistantService } from "study-assistant/services/study-assistant.service";

@Controller({
    path: 'study-assistant',
    version: '1'
})
export class StudyAssistantController {
    constructor(
        private readonly studyAssistantService: StudyAssistantService
    ) { }

    @UseGuards(AuthGuard, RolesGuard)
    @Post('chat')
    @Roles('STUDENT', 'TUTOR')
    @Throttle({
        user: {
            limit: 5,
            ttl: 60_000,
        },
    })
    async chat(@Body() dto: StudyAssistantDto) {
        return this.studyAssistantService.chat(dto);
    }
}