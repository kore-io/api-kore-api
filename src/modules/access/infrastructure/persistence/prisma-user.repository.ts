import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/shared/database/prisma.service';
import type {
  UserProfile,
  UserRepository,
} from '@/modules/access/application/ports/user-repository.port';
import { activeEmail } from '@/shared/kernel/account/active-email';

@Injectable()
export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findProfileById({ userId }: { userId: string }): Promise<UserProfile | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, platformRole: true },
    });
    return user && { ...user, email: activeEmail(user) };
  }
}
