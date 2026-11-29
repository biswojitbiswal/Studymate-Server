import { BadRequestException, ConflictException, HttpException, Injectable, InternalServerErrorException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { PrismaService } from "src/prisma/prisma.service";
import { ChangePasswordDto, ResetForgotPasswordDto, SigninDto, SignupDto, UpdateProfileDto } from "./dtos/auth.dto";
import { AuthProvider, Roles, SignupIntent } from '@prisma/client'
import * as bcrypt from 'bcrypt';
import { JwtService } from "@nestjs/jwt";
import { generateRefreshTokenPlain, hashRefreshToken, verifyRefreshToken } from "src/common/utils/token.util";
import { verificationEmailHtml } from "src/common/emails/verification-email";
import { forgotPasswordEmailHtml } from "src/common/emails/forgot-password";
import { CloudinaryService } from "cloudinary/cloudinary.service";
import { QueueService } from "queue/queue.service";


@Injectable({})
export class AuthService {
    constructor(
        private readonly prisma: PrismaService,
        private jwtService: JwtService,
        private readonly cloudinary: CloudinaryService,
        private readonly queue: QueueService
    ) { }

    private buildEmailVerificationUrl(token: string) {
        const base = process.env.ENV === 'PROD' ? process.env.FRONT_END_URL?.replace(/\/$/, '') : 'http://localhost:5173';
        // Point this endpoint to your controller that verifies the token
        return `${base}/verify-email/${encodeURIComponent(token)}`;
    }
    

    async signup(dto: SignupDto) {
        const { name, email, phone, password, signupIntent, provider } = dto;

        let hashedPassword: string | null = null;

        if (provider === AuthProvider.CREDENTIALS) {
            if (!password) {
                throw new BadRequestException('Password is required');
            }
            hashedPassword = await bcrypt.hash(password, 10);
        }

        const existing = await this.prisma.user.findUnique({
            where: { email },
        });

        if (existing && !existing.isEmailVerified) {
            await this.prisma.user.update({
                where: { id: existing.id },
                data: {
                    name,
                    phone: phone ?? existing.phone,
                    password: hashedPassword ?? existing.password,
                },
            });

            const payload = {
                id: existing.id,
                email: existing.email,
            }

            const token = await this.jwtService.signAsync(payload, {
                secret: process.env.JWT_SECRET,
                expiresIn: '1d',
            })

            const verifyUrl = this.buildEmailVerificationUrl(token);
            const html = verificationEmailHtml(verifyUrl)

            // 🔔 resend verification email here
            await this.queue.addNotificationJob({ type: "email", to: existing.email, subject: "Verify Your Email", html })


            return {
                message: 'Verification email resent. Please verify your email.',
            };
        }

        if (existing && existing.isEmailVerified) {
            throw new ConflictException('Account already exists. Please sign in.');
        }

        if (phone) {
            const phoneUser = await this.prisma.user.findFirst({
                where: { phone },
            });
            if (phoneUser) {
                throw new BadRequestException('Phone number already in use');
            }
        }

        const user = await this.prisma.$transaction(async (tx) => {
            const createdUser = await tx.user.create({
                data: {
                    name,
                    email,
                    phone: phone ?? null,
                    password: hashedPassword,
                    role: Roles.STUDENT,              // 🔒 forced
                    signupIntent,                     // STUDENT | TUTOR
                    provider,
                    isEmailVerified: false,
                },
            });

            await tx.student.create({
                data: {
                    userId: createdUser.id,
                },
            });


            return createdUser;
        });

        // 5️⃣ Send verification email
        const payload = {
            id: user.id,
            email: user.email,
        }

        const token = await this.jwtService.signAsync(payload, {
            secret: process.env.JWT_SECRET,
            expiresIn: '1d',
        })

        const verifyUrl = this.buildEmailVerificationUrl(token);
        const html = verificationEmailHtml(verifyUrl)

        // 🔔 resend verification email here
        await this.queue.addNotificationJob({ type: "email", to: user.email, subject: "Verify Your Email", html })

        return {
            message: 'Signup successful. Please verify your email.',
            data: user
        };
    }


    async emailverification(token: string) {
        try {
            const decode = await this.jwtService.verifyAsync(token, {
                secret: process.env.JWT_SECRET
            })
            if (!decode || !decode.id) throw new BadRequestException("Invalid or Expired token");

            const user = await this.prisma.user.findUnique({
                where: { id: decode.id }
            })
            if (!user) {
                throw new NotFoundException("User Not Found");
            }

            if (user.email !== decode.email) {
                throw new BadRequestException("Email verification mismatch");
            }

            if (user.isEmailVerified) {
                throw new BadRequestException("Email is already verified");
            }

            await this.prisma.user.update({
                where: { id: user.id },
                data: {
                    isEmailVerified: true
                },
            });

            return { message: "Email Verified Successfully" };
        } catch (error) {
            throw error;
        }
    }


    async signin(dto: SigninDto) {
        try {
            const user = await this.prisma.user.findUnique({
                where: { email: dto.email }
            });
            if (!user) throw new NotFoundException('User not found');

            if (user.provider !== AuthProvider.CREDENTIALS) {
                throw new BadRequestException(`This account uses ${user.provider}`);
            }

            if (!user.isEmailVerified) {
                throw new BadRequestException('Please complete verification');
            }

            if (!user.isActive) {
                throw new BadRequestException('Your account is inactive, Please contact admin.');
            }

            if (!user.password) {
                throw new BadRequestException('Password login not available');
            }

            const isPasswordValid = await bcrypt.compare(dto.password, user.password);
            if (!isPasswordValid) throw new BadRequestException('Invalid email or password');

            // create access token
            const payload = { id: user.id, email: user.email, role: user.role };
            const accessToken = await this.jwtService.signAsync(payload, { expiresIn: '15m' });

            // Create a refresh token and store only its hash on this device session.
            const refreshPlain = generateRefreshTokenPlain();
            const hashed = await hashRefreshToken(refreshPlain);
            const expiresAt = dto.rememberMe ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

            const session = await this.prisma.authSession.create({
                data: {
                    userId: user.id,
                    tokenHash: hashed,
                    expiresAt,
                },
            });
            console.log(accessToken);
            
            // return accessToken + user + refreshPlain (we will set cookie in controller / proxy)
            return {
                accessToken,
                refreshToken: refreshPlain,
                refreshTokenExpiresAt: expiresAt,
                sessionId: session.id,
                user: {
                    id: user.id,
                    name: user.name,
                    email: user.email,
                    phone: user.phone,
                    role: user.role,
                    avatar: user.avatar,
                    provider: user.provider,
                    signupIntent: user.signupIntent,
                    profileCompleted: user.profileCompleted
                },
            };
        } catch (error) {
            console.log(error);

            if (error instanceof HttpException) throw error;
            throw new InternalServerErrorException('Internal server error');
        }
    }


    async refreshTokens(sessionId: string, refreshPlain: string) {

        const session = await this.prisma.authSession.findUnique({
            where: { id: sessionId },
            include: { user: true },
        });
        if (!session) {
            throw new UnauthorizedException('Invalid refresh token');
        }

        const user = session.user;

        if (!user.isActive) {
            throw new UnauthorizedException('Your account is inactive');
        }

        // check expiry
        if (session.expiresAt < new Date()) {
            await this.prisma.authSession.delete({ where: { id: session.id } });
            throw new UnauthorizedException('Refresh token expired');
        }

        const isValid = await verifyRefreshToken(refreshPlain, session.tokenHash);
        if (!isValid) {
            throw new UnauthorizedException('Invalid refresh token');
        }

        // Rotate the refresh token atomically for this session.
        const newRefreshPlain = generateRefreshTokenPlain();
        const newHashed = await hashRefreshToken(newRefreshPlain);
        const rotated = await this.prisma.authSession.updateMany({
            where: {
                id: session.id,
                tokenHash: session.tokenHash,
            },
            data: { tokenHash: newHashed },
        });

        if (rotated.count !== 1) {
            throw new UnauthorizedException('Refresh token was already rotated');
        }

        // new access token
        const payload = { id: user.id, email: user.email, role: user.role };
        const newAccessToken = await this.jwtService.signAsync(payload, { expiresIn: '15m' });

        return {
            accessToken: newAccessToken,
            refreshToken: newRefreshPlain,
            refreshTokenExpiresAt: session.expiresAt,
            sessionId: session.id,
            user: {
                id: user.id,
                email: user.email,
                phone: user.phone,
                role: user.role,
                signupIntent: user.signupIntent,
                profileCompleted: user.profileCompleted,
                name: user.name,
                avatar: user.avatar
            }
        };
    }


    async signout(sessionId: string) {
        await this.prisma.authSession.deleteMany({
            where: { id: sessionId },
        });
        return { ok: true };
    }


    async changePassword(userId: string, dto: ChangePasswordDto) {
        try {
            const user = await this.prisma.user.findUnique({
                where: { id: userId },
            })

            if (!user) {
                throw new NotFoundException("user not found")
            }

            if (!user.password) {
                throw new BadRequestException(
                    'Password change not available for social login accounts'
                );
            }

            const passwordMatch = await bcrypt.compare(dto.oldPassword, user?.password)


            if (!passwordMatch) {
                throw new BadRequestException('Invalid credentials')
            }

            const hashedPassword = await bcrypt.hash(dto.newPassword, 10);

            await this.prisma.$transaction([
                this.prisma.user.update({
                    where: { id: userId },
                    data: { password: hashedPassword }
                }),
                this.prisma.authSession.deleteMany({
                    where: { userId },
                }),
            ])

            return {
                message: 'Password changed successfully',
            }
        } catch (error) {
            if (error instanceof HttpException) {
                throw error;
            }

            throw new InternalServerErrorException('Internal server error')
        }
    }


    async forgotPassword(email: string) {
        try {
            const user = await this.prisma.user.findUnique({
                where: { email }
            })

            if (!user) {
                return {
                    message: 'If an account exists, a reset link has been sent',
                };
            }


            const payload = {
                id: user.id,
                email: user.email,
            }

            const token = await this.jwtService.signAsync(payload, {
                secret: process.env.FORGOT_SECRET,
                expiresIn: '15m',
            })

            const base = process.env.ENV === 'PROD' ? process.env.FRONT_END_URL?.replace(/\/$/, '') : 'http://localhost:5173';
            const resetLink = `${base}/reset-password/${token}`;
            const html = forgotPasswordEmailHtml(user.name ?? 'User', resetLink)

            await this.queue.addNotificationJob({ type: "email", to: user.email, subject: "Reset Password", html })


            return {
                message: 'Resent link sent successfully',
            }
        } catch (error) {
            console.log(error);

            if (error instanceof HttpException) {
                throw error;
            }
            throw new InternalServerErrorException('Internal server error');
        }
    }


    async resetPassword(dto: ResetForgotPasswordDto, token: string) {
        try {
            const { newPassword } = dto;

            let payload: any;

            try {
                payload = this.jwtService.verify(token, {
                    secret: process.env.FORGOT_SECRET,
                });

            } catch (err) {
                throw new BadRequestException('Invalid or expired token');
            }

            const hashed = await bcrypt.hash(newPassword, 10);

            const user = await this.prisma.user.findUnique({
                where: { email: payload.email },
                select: { id: true },
            });

            if (!user) {
                throw new BadRequestException('Invalid or expired token');
            }

            await this.prisma.$transaction([
                this.prisma.user.update({
                    where: { id: user.id },
                    data: { password: hashed },
                }),
                this.prisma.authSession.deleteMany({
                    where: { userId: user.id },
                }),
            ]);

            return { message: "Reset password successful" };
        } catch (error) {
            if (error instanceof HttpException) {
                throw error;
            }
            throw new InternalServerErrorException('Internal server error');
        }
    }


    async toggle(userId: string) {
        try {
            const user = await this.prisma.user.findUnique({
                where: { id: userId }
            });

            if (!user) {
                throw new NotFoundException('User not found');
            }

            const newStatus = !user.isActive;

            await this.prisma.user.update({
                where: { id: user.id },
                data: {
                    isActive: newStatus
                }
            });

            if (!newStatus) {
                await this.prisma.authSession.deleteMany({
                    where: { userId: user.id },
                });
            }

            return {
                message: `User ${newStatus ? 'ACTIVATED' : 'DEACTIVATED'} successfully`
            };
        } catch (error) {
            throw error;
        }
    }


    async update(userId: string, dto: UpdateProfileDto, file?: Express.Multer.File) {
        try {
            const user = await this.prisma.user.findUnique({
                where: { id: userId }
            })

            if (!user) {
                throw new NotFoundException("User not found");
            }

            let avatar: string | null = null;
            if (file) {
                if (!file.mimetype.startsWith('image/')) {
                    throw new BadRequestException('Only image files are allowed');
                }

                const upload = await this.cloudinary.uploadFile(file.buffer, {
                    folder: 'studymate/student',
                });

                avatar = upload.url;
            }

            const userUpdateData: any = {};

            if (dto.name) {
                userUpdateData.name = dto.name;
            }

            if (avatar) {
                userUpdateData.avatar = avatar;
            }

            if (dto.email) {
                userUpdateData.email = dto.email;
            }

            if (dto.phone) {
                userUpdateData.phone = dto.phone;
            }

            await this.prisma.user.update({
                where: { id: user.id },
                data: userUpdateData
            })

            return {
                message: 'Profile updated successfully',
            }
        } catch (error) {
            console.log(error);
            throw error;
        }
    }
}
