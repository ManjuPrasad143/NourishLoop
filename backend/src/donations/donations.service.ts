import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, IsNull, LessThanOrEqual, MoreThan } from 'typeorm';
import { Cron } from '@nestjs/schedule';
import { CreateDonationDto, ClaimDonationDto } from './dto/donations.dto';
import { Donation, DonationStatus } from './entities/donation.entity';
import { User, UserRole } from '../auth/entities/user.entity';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { EventsGateway } from '../events/events.gateway';
import { RedisService } from '../common/redis.service';

@Injectable()
export class DonationsService {
  private readonly logger = new Logger(DonationsService.name);

  constructor(
    @InjectRepository(Donation)
    private donationsRepository: Repository<Donation>,
    @InjectRepository(User)
    private usersRepository: Repository<User>,
    @Inject(CACHE_MANAGER)
    private cacheManager: Record<string, any>,
    private eventsGateway: EventsGateway,
    private redisService: RedisService,
  ) {}

  private async invalidateCache(): Promise<void> {
    try {
      if (typeof this.cacheManager.clear === 'function') {
        await this.cacheManager.clear();
      } else if (typeof this.cacheManager.reset === 'function') {
        await this.cacheManager.reset();
      }
      this.logger.debug('Donation cache invalidated');
    } catch (error) {
      this.logger.warn(
        'Failed to invalidate cache, it will expire naturally',
        error,
      );
    }
  }

  async create(createDonationDto: CreateDonationDto, userId: string) {
    const preparationDate = this.validateFoodSafety(createDonationDto);

    const donation = this.donationsRepository.create({
      ...createDonationDto,
      preparationTime: preparationDate.toISOString(),
      donorId: userId,
      status: DonationStatus.AVAILABLE,
    });

    const saved = await this.donationsRepository.save(donation);

    const donor = await this.usersRepository.findOne({ where: { id: userId } });
    if (donor) {
      donor.karmaPoints = (donor.karmaPoints || 0) + 10;
      const newBadges = this.checkAndAwardBadges(donor);
      if (newBadges.length > 0) {
        donor.badges = [...new Set([...(donor.badges || []), ...newBadges])];
        for (const badge of newBadges) {
          this.eventsGateway.emitNotification({
            title: 'New Badge Earned!',
            message: `Congratulations! You earned the ${badge} badge.`,
            type: 'new_food_nearby',
          });
        }
      }
      await this.usersRepository.save(donor);
    }

    this.eventsGateway.emitDonationCreated(saved);

    this.eventsGateway.emitNotification({
      title: 'New Donation Available',
      message: `${saved.name || 'A new food donation'} is now available for pickup.`,
      type: 'new_food_nearby',
    });

    if (this.redisService) {
      await this.redisService.deleteKeysByPattern('*donations*');
    }

    await this.invalidateCache();
    return saved;
  }

  private validateFoodSafety(createDonationDto: CreateDonationDto): Date {
    const now = new Date();
    const expiryDate = new Date(createDonationDto.expiryTime);
    const preparationDate = createDonationDto.preparationTime
      ? new Date(createDonationDto.preparationTime)
      : now;

    // 1. Check if expiry time is in the past
    if (expiryDate <= now) {
      throw new BadRequestException(
        'Donation expiry time cannot be in the past',
      );
    }

    // 2. Check if preparation time is in the future
    if (preparationDate > now) {
      throw new BadRequestException('Preparation time cannot be in the future');
    }

    const pickupStart = createDonationDto.pickupAvailableFrom
      ? new Date(createDonationDto.pickupAvailableFrom)
      : null;
    const pickupEnd = createDonationDto.pickupAvailableUntil
      ? new Date(createDonationDto.pickupAvailableUntil)
      : null;

    if (Boolean(pickupStart) !== Boolean(pickupEnd)) {
      throw new BadRequestException(
        'Provide both pickup availability start and end times, or leave both empty.',
      );
    }

    if (pickupStart && pickupEnd) {
      if (pickupStart < now) {
        throw new BadRequestException(
          'Pickup availability cannot start in the past.',
        );
      }
      if (pickupEnd <= pickupStart) {
        throw new BadRequestException(
          'Pickup availability end must be after its start.',
        );
      }
      if (pickupEnd > expiryDate) {
        throw new BadRequestException(
          'Pickup availability cannot end after the food safety expiry time.',
        );
      }
    }

    // 3. Define high-risk food types and their safe consumption windows
    const highRiskFoodTypes = ['cooked', 'dairy', 'meat', 'poultry', 'seafood'];
    const foodTypeLower = createDonationDto.foodType.toLowerCase();
    const isHighRisk = highRiskFoodTypes.some((type) =>
      foodTypeLower.includes(type),
    );

    // 4. Apply stricter rules only for high-risk foods
    if (isHighRisk) {
      const minSafeWindowHours = 2;
      const safeLimit = new Date(
        now.getTime() + minSafeWindowHours * 60 * 60 * 1000,
      );

      if (expiryDate < safeLimit) {
        throw new BadRequestException(
          `High-risk food (${createDonationDto.foodType}) must have at least ${minSafeWindowHours} hours of safe consumption window remaining.`,
        );
      }
    }
    // Non-high-risk foods (e.g. bakery, produce, canned): only reject if already expired (handled above)
    return preparationDate;
  }

  @Cron('*/5 * * * *')
  async handleExpiredDonations(): Promise<void> {
    const now = new Date();
    this.logger.log('Running expiry cron job...');

    try {
      const expiredDonations = await this.donationsRepository.find({
        where: {
          status: In([DonationStatus.AVAILABLE, DonationStatus.CLAIMED]),
          expiryTime: LessThanOrEqual(now),
        },
      });

      if (expiredDonations.length === 0) {
        this.logger.log('No expired donations found.');
        return;
      }

      for (const donation of expiredDonations) {
        donation.status = DonationStatus.EXPIRED;
      }

      await this.donationsRepository.save(expiredDonations);
      await this.invalidateCache();

      this.logger.log(
        `Expired ${expiredDonations.length} donation(s) that passed their safe consumption time.`,
      );
    } catch (error) {
      this.logger.error('Expiry cron job failed', error);
    }
  }

  async findAll(
    latitude?: number,
    longitude?: number,
    radius: number = 5,
    statusFilter?: string[],
  ) {
    // First, mark any expired donations that the cron hasn't caught yet
    const now = new Date();
    try {
      const missed = await this.donationsRepository.find({
        where: {
          status: In([DonationStatus.AVAILABLE, DonationStatus.CLAIMED]),
          expiryTime: LessThanOrEqual(now),
        },
      });
      if (missed.length > 0) {
        for (const d of missed) {
          d.status = DonationStatus.EXPIRED;
        }
        await this.donationsRepository.save(missed);
        this.logger.log(
          `Marked ${missed.length} expired donation(s) on-the-fly.`,
        );
      }
    } catch (error) {
      this.logger.warn('Failed to mark expired donations on-the-fly', error);
    }

    const defaultStatuses = [
      DonationStatus.AVAILABLE,
      DonationStatus.CLAIMED,
      DonationStatus.PICKED_UP,
      DonationStatus.DELIVERED,
    ];
    const statuses = statusFilter?.length
      ? statusFilter.filter((s) =>
          Object.values(DonationStatus).includes(s as DonationStatus),
        )
      : defaultStatuses;
    const activeStatuses = In(statuses.length ? statuses : defaultStatuses);

    if (!latitude || !longitude) {
      try {
        return await this.donationsRepository.find({
          where: { status: activeStatuses },
          order: { createdAt: 'DESC' },
        });
      } catch (error) {
        console.error('Error fetching donations:', error);
        return [];
      }
    }

    try {
      return await this.donationsRepository
        .createQueryBuilder('donation')
        .where('donation.status IN (:...statuses)', {
          statuses: statuses.length ? statuses : defaultStatuses,
        })
        .addSelect(
          `(6371 * acos(cos(radians(:lat)) * cos(radians(donation.latitude)) * cos(radians(donation.longitude) - radians(:lon)) + sin(radians(:lat)) * sin(radians(donation.latitude))))`,
          'distance',
        )
        .having('distance < :radius')
        .setParameters({ lat: latitude, lon: longitude, radius })
        .orderBy('distance', 'ASC')
        .getMany();
    } catch (error) {
      console.error(
        'Error with distance query, returning all donations:',
        error,
      );
      return await this.donationsRepository.find({
        where: { status: activeStatuses },
        order: { createdAt: 'DESC' },
      });
    }
  }

  async findMine(userId: string) {
    const user = await this.usersRepository.findOne({
      where: { id: userId },
      select: ['id', 'role'],
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    let donations: Donation[];
    switch (user.role) {
      case UserRole.DONOR:
        donations = await this.donationsRepository.find({
          where: { donorId: userId },
          order: { createdAt: 'DESC' },
        });
        break;
      case UserRole.NGO:
        donations = await this.donationsRepository.find({
          where: [
            { status: DonationStatus.AVAILABLE },
            { claimedById: userId },
          ],
          order: { createdAt: 'DESC' },
        });
        break;
      case UserRole.VOLUNTEER:
        donations = await this.donationsRepository.find({
          where: { volunteerId: userId },
          order: { createdAt: 'DESC' },
        });
        break;
      default:
        donations = [];
    }

    const contactIds = [
      ...new Set(
        donations
          .map((donation) => {
            if (user.role === UserRole.DONOR && donation.donorId === userId) {
              return donation.claimedById;
            }
            if (
              user.role === UserRole.NGO &&
              donation.status === DonationStatus.AVAILABLE
            ) {
              return donation.donorId;
            }
            if (user.role === UserRole.NGO && donation.claimedById === userId) {
              return donation.donorId;
            }
            if (
              user.role === UserRole.VOLUNTEER &&
              donation.volunteerId === userId
            ) {
              return donation.donorId;
            }
            return undefined;
          })
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    const contacts = contactIds.length
      ? await this.usersRepository.find({
          where: { id: In(contactIds) },
          select: ['id', 'name', 'organizationName', 'phone', 'address'],
        })
      : [];
    const contactsById = new Map(
      contacts.map((contact) => [contact.id, contact]),
    );

    return donations.map((donation) => {
      const contactId =
        user.role === UserRole.DONOR
          ? donation.claimedById
          : user.role === UserRole.NGO &&
              (donation.status === DonationStatus.AVAILABLE ||
                donation.claimedById === userId)
            ? donation.donorId
            : user.role === UserRole.VOLUNTEER &&
                donation.volunteerId === userId
              ? donation.donorId
              : undefined;
      const contact = contactId ? contactsById.get(contactId) : undefined;

      return {
        ...donation,
        contact: contact
          ? {
              name: contact.organizationName || contact.name,
              phone: contact.phone || undefined,
              address: contact.address || undefined,
            }
          : undefined,
      };
    });
  }

  async claim(id: string, claimDto: ClaimDonationDto, userId: string) {
    const result = await this.donationsRepository.manager.transaction(
      async (transactionalEntityManager) => {
        const donation = await transactionalEntityManager.findOne(Donation, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        const user = await transactionalEntityManager.findOne(User, {
          where: { id: userId },
        });

        if (!donation) {
          throw new NotFoundException('Donation not found');
        }
        if (donation.status !== DonationStatus.AVAILABLE) {
          throw new BadRequestException('Donation already claimed');
        }
        if (!user) {
          throw new NotFoundException('User not found');
        }

        if (
          donation.expiryTime &&
          new Date(donation.expiryTime) <= new Date()
        ) {
          donation.status = DonationStatus.EXPIRED;
          await transactionalEntityManager.save(donation);
          throw new BadRequestException(
            'This donation has expired and can no longer be claimed.',
          );
        }

        if (user.role !== UserRole.NGO) {
          throw new BadRequestException('Only NGOs can claim donations');
        }

        const now = new Date();
        if (
          donation.pickupAvailableFrom &&
          new Date(donation.pickupAvailableFrom) > now
        ) {
          throw new BadRequestException(
            'This donation is not available for pickup yet.',
          );
        }
        if (
          donation.pickupAvailableUntil &&
          new Date(donation.pickupAvailableUntil) <= now
        ) {
          throw new BadRequestException(
            'The pickup availability window for this donation has ended.',
          );
        }

        if (
          user.dailyIntakeCapacity !== null &&
          user.dailyIntakeCapacity !== undefined
        ) {
          if (user.capacityUnit && donation.unit) {
            const ngoUnit = user.capacityUnit.trim().toLowerCase();
            const donationUnit = donation.unit.trim().toLowerCase();

            if (ngoUnit !== donationUnit) {
              throw new BadRequestException(
                `Unit mismatch: NGO capacity is in ${user.capacityUnit}, but donation is in ${donation.unit}.`,
              );
            }
          }

          if (
            user.currentIntakeLoad + donation.quantity >
            user.dailyIntakeCapacity
          ) {
            throw new BadRequestException(
              `Claim exceeds daily intake capacity. Current load: ${user.currentIntakeLoad}, Capacity: ${user.dailyIntakeCapacity}`,
            );
          }
        }

        donation.status = DonationStatus.CLAIMED;
        donation.claimedById = userId;

        user.currentIntakeLoad += donation.quantity;

        user.karmaPoints = (user.karmaPoints || 0) + 10;
        const newBadges = this.checkAndAwardBadges(user);
        if (newBadges.length > 0) {
          user.badges = [...new Set([...(user.badges || []), ...newBadges])];
        }

        await transactionalEntityManager.save(user);
        const saved = await transactionalEntityManager.save(donation);
        let assignedVolunteer: User | undefined;

        try {
          const availableVolunteers = await this.usersRepository.find({
            where: { role: UserRole.VOLUNTEER, isAvailable: true },
            select: ['id', 'latitude', 'longitude'],
          });

          if (availableVolunteers.length > 0) {
            let assigned = availableVolunteers[0];
            if (saved.latitude && saved.longitude) {
              const withDistance = availableVolunteers.map((v: any) => {
                const dLat =
                  ((v.latitude || 0) - saved.latitude) * (Math.PI / 180);
                const dLon =
                  ((v.longitude || 0) - saved.longitude) * (Math.PI / 180);
                const a =
                  Math.sin(dLat / 2) ** 2 +
                  Math.cos((saved.latitude * Math.PI) / 180) *
                    Math.cos(((v.latitude || 0) * Math.PI) / 180) *
                    Math.sin(dLon / 2) ** 2;
                return {
                  volunteer: v,
                  dist: 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)),
                };
              });
              withDistance.sort((a, b) => a.dist - b.dist);
              assigned = withDistance[0].volunteer;
            }
            saved.volunteerId = assigned.id;
            await transactionalEntityManager.save(saved);
            assignedVolunteer = assigned;
          }
        } catch (e) {
          this.logger.warn('Auto-assign volunteer failed (non-critical):', e);
        }

        return {
          donation: saved,
          assignedVolunteer,
          ngoName: user.organizationName || user.name || 'NGO',
          newBadges,
        };
      },
    );

    for (const badge of result.newBadges) {
      this.eventsGateway.emitNotification({
        title: 'New Badge Earned!',
        message: `Congratulations! You earned the ${badge} badge.`,
        type: 'new_food_nearby',
        targetUserIds: [userId],
      });
    }

    if (result.assignedVolunteer) {
      this.eventsGateway.emitVolunteerAssigned({
        volunteerId: result.assignedVolunteer.id,
        donationId: result.donation.id,
        donationName: result.donation.name,
        donorAddress: result.donation.address || 'See donation details',
        ngoName: result.ngoName,
      });
      this.eventsGateway.emitNotification({
        title: '🚗 Pickup Assignment',
        message: `You've been assigned to pick up "${result.donation.name}". Check your dashboard!`,
        type: 'pickup_assigned',
        targetUserIds: [result.assignedVolunteer.id],
      });
    }

    this.eventsGateway.emitDonationClaimed(result.donation);
    this.eventsGateway.emitNotification({
      title: 'Donation Claimed',
      message: `Your donation has been claimed by an NGO.`,
      type: 'food_claimed',
      targetUserIds: [result.donation.donorId],
    });

    await this.invalidateCache();
    return result.donation;
  }

  async updateStatus(id: string, status: DonationStatus, userId: string) {
    return await this.donationsRepository.manager.transaction(
      async (transactionalEntityManager) => {
        const donation = await transactionalEntityManager.findOne(Donation, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });

        if (!donation) {
          throw new NotFoundException('Donation not found');
        }

        const requestingUser = await transactionalEntityManager.findOne(User, {
          where: { id: userId },
        });

        if (!requestingUser) {
          throw new NotFoundException('User not found');
        }

        const oldStatus = donation.status;
        const isAssignedVolunteer =
          requestingUser.role === UserRole.VOLUNTEER &&
          donation.volunteerId === userId;
        const isClaimingNgo =
          requestingUser.role === UserRole.NGO &&
          donation.claimedById === userId;
        const isAuthorized =
          (status === DonationStatus.PICKED_UP &&
            oldStatus === DonationStatus.CLAIMED &&
            isAssignedVolunteer) ||
          (status === DonationStatus.DELIVERED &&
            oldStatus === DonationStatus.PICKED_UP &&
            isAssignedVolunteer) ||
          (status === DonationStatus.AVAILABLE &&
            (oldStatus === DonationStatus.CLAIMED ||
              oldStatus === DonationStatus.PICKED_UP) &&
            isClaimingNgo);

        if (!isAuthorized) {
          throw new BadRequestException(
            'You are not authorized to update this donation status',
          );
        }

        if (status === DonationStatus.DELIVERED) {
          if (donation.claimedById) {
            const claimedNgo = await transactionalEntityManager.findOne(User, {
              where: { id: donation.claimedById },
            });

            if (claimedNgo) {
              claimedNgo.currentIntakeLoad = Math.max(
                0,
                claimedNgo.currentIntakeLoad - donation.quantity,
              );

              const NGO_KARMA = 20;
              claimedNgo.karmaPoints =
                (claimedNgo.karmaPoints || 0) + NGO_KARMA;

              const ngoBadges = this.checkAndAwardBadges(claimedNgo);
              if (ngoBadges.length > 0) {
                claimedNgo.badges = [
                  ...new Set([...(claimedNgo.badges || []), ...ngoBadges]),
                ];
              }

              await transactionalEntityManager.save(claimedNgo);
            }
          }

          if (requestingUser.role === UserRole.VOLUNTEER) {
            const VOLUNTEER_KARMA = 50;
            requestingUser.karmaPoints =
              (requestingUser.karmaPoints || 0) + VOLUNTEER_KARMA;

            const volunteerNewBadges = this.checkAndAwardBadges(requestingUser);
            if (volunteerNewBadges.length > 0) {
              requestingUser.badges = [
                ...new Set([
                  ...(requestingUser.badges || []),
                  ...volunteerNewBadges,
                ]),
              ];
            }

            await transactionalEntityManager.save(requestingUser);

            if (!donation.volunteerId) {
              donation.volunteerId = userId;
            }
          }

          if (donation.donorId) {
            const donor = await transactionalEntityManager.findOne(User, {
              where: { id: donation.donorId },
            });
            if (donor) {
              const DONOR_KARMA = 30;
              donor.karmaPoints = (donor.karmaPoints || 0) + DONOR_KARMA;

              const donorNewBadges = this.checkAndAwardBadges(donor);
              if (donorNewBadges.length > 0) {
                donor.badges = [
                  ...new Set([...(donor.badges || []), ...donorNewBadges]),
                ];
              }

              await transactionalEntityManager.save(donor);
            }
          }

          donation.status = DonationStatus.DELIVERED;
          donation.deliveredAt = new Date();
          await transactionalEntityManager.save(donation);
          await this.invalidateCache();

          this.eventsGateway.emitNotification({
            title: 'Delivery Confirmed',
            message: `A donation has been successfully delivered!`,
            type: 'delivery_confirmed',
          });

          return {
            ...donation,
            karmaAwarded: requestingUser.role === UserRole.VOLUNTEER ? 50 : 0,
            donorKarmaAwarded: 30,
          };
        }

        if (status === DonationStatus.PICKED_UP) {
          donation.pickedUpAt = new Date();
          donation.volunteerId = userId;
        }

        if (
          status === DonationStatus.AVAILABLE &&
          (oldStatus === DonationStatus.CLAIMED ||
            oldStatus === DonationStatus.PICKED_UP)
        ) {
          const claimedUser = await transactionalEntityManager.findOne(User, {
            where: { id: donation.claimedById },
          });

          if (claimedUser) {
            claimedUser.currentIntakeLoad = Math.max(
              0,
              claimedUser.currentIntakeLoad - donation.quantity,
            );
            await transactionalEntityManager.save(claimedUser);
          }

          donation.claimedById = null;
          donation.volunteerId = null;
        }

        donation.status = status;
        await transactionalEntityManager.save(donation);
        await this.invalidateCache();

        return donation;
      },
    );
  }

  async getMonthlyStats(userId: string) {
    try {
      const user = await this.usersRepository.findOne({
        where: { id: userId },
      });
      const role = user?.role || 'DONOR';

      const months: { year: number; month: number; label: string }[] = [];
      for (let i = 5; i >= 0; i--) {
        const d = new Date();
        d.setDate(1);
        d.setMonth(d.getMonth() - i);
        const labels = [
          'Jan',
          'Feb',
          'Mar',
          'Apr',
          'May',
          'Jun',
          'Jul',
          'Aug',
          'Sep',
          'Oct',
          'Nov',
          'Dec',
        ];
        months.push({
          year: d.getFullYear(),
          month: d.getMonth(),
          label: labels[d.getMonth()],
        });
      }

      const allDonations = await this.donationsRepository.find({
        where:
          role === 'NGO'
            ? { claimedById: userId }
            : role === 'VOLUNTEER'
              ? { volunteerId: userId }
              : { donorId: userId },
        order: { createdAt: 'ASC' },
      });

      const monthlyData = months.map(({ year, month, label }) => {
        const inMonth = allDonations.filter((d) => {
          const dt = new Date(d.createdAt);
          return dt.getFullYear() === year && dt.getMonth() === month;
        });
        const delivered = inMonth.filter(
          (d) => d.status === DonationStatus.DELIVERED,
        ).length;
        const claimed = inMonth.filter(
          (d) =>
            d.status === DonationStatus.CLAIMED ||
            d.status === DonationStatus.PICKED_UP ||
            d.status === DonationStatus.DELIVERED,
        ).length;
        return {
          label,
          total: inMonth.length,
          delivered,
          claimed,
          meals: delivered * 10,
        };
      });

      return { success: true, data: monthlyData };
    } catch {
      return { success: true, data: [] };
    }
  }

  async getCommunityStats() {
    try {
      const total = await this.donationsRepository.count();
      const delivered = await this.donationsRepository.count({
        where: { status: DonationStatus.DELIVERED },
      });
      const active = await this.donationsRepository.count({
        where: { status: DonationStatus.AVAILABLE },
      });
      const totalDonors = await this.usersRepository.count({
        where: { role: 'DONOR' as any },
      });
      const totalNGOs = await this.usersRepository.count({
        where: { role: 'NGO' as any },
      });
      const totalVolunteers = await this.usersRepository.count({
        where: { role: 'VOLUNTEER' as any },
      });

      return {
        success: true,
        data: {
          totalDonations: total,
          deliveredDonations: delivered,
          activeDonations: active,
          mealsProvided: delivered * 10,
          kgRescued: delivered * 5,
          co2Saved: Math.floor(delivered * 5 * 2.5),
          totalDonors,
          totalNGOs,
          totalVolunteers,
        },
      };
    } catch {
      return {
        success: true,
        data: {
          totalDonations: 0,
          deliveredDonations: 0,
          activeDonations: 0,
          mealsProvided: 0,
          kgRescued: 0,
          co2Saved: 0,
          totalDonors: 0,
          totalNGOs: 0,
          totalVolunteers: 0,
        },
      };
    }
  }

  async getVolunteerDeliveries(userId: string) {
    const user = await this.usersRepository.findOne({
      where: { id: userId },
      select: ['id', 'role'],
    });
    if (!user || user.role !== UserRole.VOLUNTEER) {
      throw new ForbiddenException(
        'Only volunteers can view assigned deliveries',
      );
    }

    return (await this.findMine(userId)).filter((donation) =>
      [DonationStatus.CLAIMED, DonationStatus.PICKED_UP].includes(
        donation.status,
      ),
    );
  }

  async getAvailableVolunteerTasks(userId: string) {
    const user = await this.usersRepository.findOne({
      where: { id: userId },
      select: ['id', 'role'],
    });
    if (!user || user.role !== UserRole.VOLUNTEER) {
      throw new ForbiddenException(
        'Only volunteers can view available delivery tasks',
      );
    }

    return this.donationsRepository.find({
      where: {
        status: DonationStatus.CLAIMED,
        volunteerId: IsNull(),
        expiryTime: MoreThan(new Date()),
      },
      order: { createdAt: 'DESC' },
    });
  }

  async assignVolunteer(id: string, userId: string) {
    const result = await this.donationsRepository.manager.transaction(
      async (transactionalEntityManager) => {
        const donation = await transactionalEntityManager.findOne(Donation, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!donation) {
          throw new NotFoundException('Donation not found');
        }

        const volunteer = await transactionalEntityManager.findOne(User, {
          where: { id: userId },
        });
        if (!volunteer || volunteer.role !== UserRole.VOLUNTEER) {
          throw new ForbiddenException('Only volunteers can accept tasks');
        }
        if (!volunteer.isAvailable) {
          throw new BadRequestException(
            'Set your volunteer availability to available before accepting a task',
          );
        }
        if (donation.status !== DonationStatus.CLAIMED) {
          throw new BadRequestException(
            'Only claimed donations can be accepted as delivery tasks',
          );
        }
        if (
          donation.expiryTime &&
          new Date(donation.expiryTime) <= new Date()
        ) {
          throw new BadRequestException(
            'This donation has expired and can no longer be accepted.',
          );
        }
        if (donation.volunteerId && donation.volunteerId !== userId) {
          throw new BadRequestException(
            'This delivery task has already been assigned',
          );
        }

        const newlyAssigned = !donation.volunteerId;
        if (newlyAssigned) {
          donation.volunteerId = userId;
          await transactionalEntityManager.save(donation);
        }

        const ngo = donation.claimedById
          ? await transactionalEntityManager.findOne(User, {
              where: { id: donation.claimedById },
            })
          : null;

        return {
          donation,
          volunteer,
          ngo,
          newlyAssigned,
        };
      },
    );

    if (result.newlyAssigned) {
      this.eventsGateway.emitVolunteerAssigned({
        volunteerId: result.volunteer.id,
        donationId: result.donation.id,
        donationName: result.donation.name,
        donorAddress: result.donation.address || 'See donation details',
        ngoName: result.ngo?.organizationName || result.ngo?.name || 'NGO',
      });
      this.eventsGateway.emitNotification({
        title: '🚗 Pickup Assignment',
        message: `You've accepted "${result.donation.name}". Check your dashboard!`,
        type: 'pickup_assigned',
        targetUserIds: [result.volunteer.id],
      });
    }

    return result.donation;
  }

  async getLeaderboard(scope: string = 'all', role?: string) {
    try {
      const roleFilter =
        role && ['DONOR', 'NGO', 'VOLUNTEER'].includes(role.toUpperCase())
          ? (role.toUpperCase() as UserRole)
          : undefined;

      // For 'all' scope, rank by karmaPoints directly
      if (scope === 'all') {
        const where: any = { isActive: true };
        if (roleFilter) where.role = roleFilter;

        const users = await this.usersRepository.find({
          where,
          order: { karmaPoints: 'DESC' },
          take: 20,
          select: ['id', 'name', 'organizationName', 'role', 'karmaPoints'],
        });

        return {
          success: true,
          data: users
            .filter((u) => u.role !== UserRole.ADMIN)
            .map((u) => ({
              id: u.id,
              name: u.organizationName || u.name,
              role:
                u.role === UserRole.DONOR
                  ? 'Donor'
                  : u.role === UserRole.NGO
                    ? 'NGO'
                    : 'Volunteer',
              score: u.karmaPoints,
            })),
        };
      }

      // For weekly/monthly, count delivered donations within the time window
      const now = new Date();
      const since = new Date();
      if (scope === 'weekly') {
        since.setDate(now.getDate() - 7);
      } else {
        since.setDate(now.getDate() - 30);
      }

      // Count deliveries per user in the time window
      const qb = this.donationsRepository
        .createQueryBuilder('d')
        .select('d.donorId', 'userId')
        .addSelect('COUNT(*)', 'score')
        .where('d.status = :status', { status: DonationStatus.DELIVERED })
        .andWhere('d.deliveredAt >= :since', { since })
        .groupBy('d.donorId')
        .orderBy('score', 'DESC')
        .limit(20);

      const donorScores = await qb.getRawMany();

      // Also count claims for NGOs
      const ngoQb = this.donationsRepository
        .createQueryBuilder('d')
        .select('d.claimedById', 'userId')
        .addSelect('COUNT(*)', 'score')
        .where('d.status IN (:...statuses)', {
          statuses: [
            DonationStatus.DELIVERED,
            DonationStatus.PICKED_UP,
            DonationStatus.CLAIMED,
          ],
        })
        .andWhere('d.createdAt >= :since', { since })
        .andWhere('d.claimedById IS NOT NULL')
        .groupBy('d.claimedById')
        .orderBy('score', 'DESC')
        .limit(20);

      const ngoScores = await ngoQb.getRawMany();

      // Merge scores
      const scoreMap = new Map<string, number>();
      for (const row of [...donorScores, ...ngoScores]) {
        if (row.userId) {
          scoreMap.set(
            row.userId,
            (scoreMap.get(row.userId) || 0) + Number(row.score),
          );
        }
      }

      const userIds = [...scoreMap.keys()];
      if (userIds.length === 0) return { success: true, data: [] };

      const users = await this.usersRepository.find({
        where: { id: In(userIds) },
        select: ['id', 'name', 'organizationName', 'role'],
      });

      const userMap = new Map(users.map((u) => [u.id, u]));

      let results = userIds
        .map((uid) => {
          const u = userMap.get(uid);
          if (!u || u.role === UserRole.ADMIN) return null;
          return {
            id: u.id,
            name: u.organizationName || u.name,
            role:
              u.role === UserRole.DONOR
                ? 'Donor'
                : u.role === UserRole.NGO
                  ? 'NGO'
                  : 'Volunteer',
            score: scoreMap.get(uid) || 0,
          };
        })
        .filter(Boolean)
        .sort((a: any, b: any) => b.score - a.score);

      if (roleFilter) {
        const roleLabel =
          roleFilter === UserRole.DONOR
            ? 'Donor'
            : roleFilter === UserRole.NGO
              ? 'NGO'
              : 'Volunteer';
        results = results.filter((r: any) => r.role === roleLabel);
      }

      return { success: true, data: results };
    } catch (error) {
      this.logger.error('Leaderboard query failed', error);
      return { success: true, data: [] };
    }
  }

  private checkAndAwardBadges(user: User): string[] {
    const newBadges: string[] = [];
    const currentBadges = user.badges || [];

    const badgeRules = [
      { threshold: 10, badge: 'Newcomer', emoji: '🌱' },
      { threshold: 50, badge: 'Local Hero', emoji: '🦸' },
      { threshold: 150, badge: 'Champion', emoji: '🏆' },
      { threshold: 300, badge: 'Legend', emoji: '⭐' },
      { threshold: 500, badge: 'Superhero', emoji: '💫' },
    ];

    for (const rule of badgeRules) {
      const badgeName = `${rule.emoji} ${rule.badge}`;

      if (
        user.karmaPoints >= rule.threshold &&
        !currentBadges.includes(badgeName)
      ) {
        newBadges.push(badgeName);
      }
    }

    return newBadges;
  }
}
