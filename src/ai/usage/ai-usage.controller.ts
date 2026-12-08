import {
    Body,
    Controller,
    Get,
    Param,
    Patch,
    Post,
    ParseEnumPipe,
    UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Roles } from 'common/decorator/roles.decorator';
import { RolesGuard } from 'common/guards/roles.guard';
import { CreateAIUsageLimitDto, UpdateAIUsageLimitDto, UpdateAIUsageLimitStatusDto } from './limits/dtos/ai-usage-limit.dto';
import { AIUsageLimitService } from './limits/ai-usage-limit.service';


@Controller('ai-usage')
export class AIUsageController {
    constructor(
        private readonly usageLimitService: AIUsageLimitService,
    ) { }

    @UseGuards(AuthGuard, RolesGuard)
    @Roles('ADMIN')
    @Post('limits')
    create(
        @Body() dto: CreateAIUsageLimitDto,
    ) {
        return this.usageLimitService.create(dto);
    }


    @UseGuards(AuthGuard, RolesGuard)
    @Roles('ADMIN')
    @Get('limits')
    findAll() {
        return this.usageLimitService.findAll();
    }

    @UseGuards(AuthGuard, RolesGuard)
    @Roles('ADMIN')
    @Get('limits/:role')
    findByRole(
        @Param('role') role: string
    ) {
        return this.usageLimitService.findByRole(role);
    }


    @UseGuards(AuthGuard, RolesGuard)
    @Roles('ADMIN')
    @Patch('limits/:role')
    update(
        @Param('role') role: string,

        @Body() dto: UpdateAIUsageLimitDto,
    ) {
        return this.usageLimitService.update(role, dto);
    }


    @UseGuards(AuthGuard, RolesGuard)
    @Roles('ADMIN')
    @Patch('limits/:role/status')
    toggleStatus(
        @Param('role') role: string,
        @Body() dto: UpdateAIUsageLimitStatusDto,
    ) {
        return this.usageLimitService.toggleStatus(
            role,
            dto.isEnabled,
        );
    }
}