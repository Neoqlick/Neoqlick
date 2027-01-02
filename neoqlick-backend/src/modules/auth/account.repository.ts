import { Injectable } from '@nestjs/common';
import { readStored } from '../swipe/swipe-flash-stickers.rules.js';
import { exportedPlace, PLACE_EXPORT_SELECT } from '../swipe/swipe-places.view.js';
import type { Locale, Prisma, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { deleteUserRecomputingRatings } from '../cruising/cruising.repository.js';
import {
  authorSees,
  authorStatus,
  type FlashEndReason,
  type FlashHiddenCause,
  type FlashStatus,
} from '../swipe/swipe-flash.rules.js';
import { maskEmail } from '../../common/mask-email.js';
import { CallsRepository } from '../calls/calls.repository.js';
import { roleOf, shownEnd } from '../calls/calls.rules.js';
import { circleViewerOf, viewableFlashWhere } from '../swipe/swipe-flash.viewable.js';
import { KEPT_REJECT_REASON } from '../swipe/swipe-photo.rules.js';

export type EmailChangeResult =
  { status: 'done'; user: User; oldEmail: string } | { status: 'invalid' } | { status: 'taken' };

/** Persistence for what people do with their own account: profile, email, export, deletion. */
@Injectable()
export class AccountRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly callLog: CallsRepository,
  ) {}

  findById(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  /** Whether `email` has an account. */
  emailTaken(email: string): Promise<boolean> {
    return this.prisma.user.count({ where: { email } }).then((count) => count > 0);
  }

  updateProfile(
    id: string,
    data: { name?: string; locale?: Locale; username?: string | null; avatarKey?: string | null },
  ): Promise<User> {
    return this.prisma.user.update({ where: { id }, data });
  }

  /** Every profile photo still in use. */
  async avatarKeys(): Promise<Set<string>> {
    const rows = await this.prisma.user.findMany({
      where: { avatarKey: { not: null } },
      select: { avatarKey: true },
    });
    return new Set(rows.map((row) => row.avatarKey as string));
  }

  /** Who holds a username now, if anyone. */
  usernameOwner(username: string): Promise<{ id: string } | null> {
    return this.prisma.user.findUnique({
      where: { username },
      select: { id: true },
    });
  }

  /** Replaces the user's pending email change with this one. */
  async replaceEmailChange(
    userId: string,
    newEmail: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.emailChangeToken.deleteMany({ where: { userId, usedAt: null } }),
      this.prisma.emailChangeToken.create({ data: { userId, newEmail, tokenHash, expiresAt } }),
    ]);
  }

  /**
   * Spends the token and moves the account to its new email, ending every session (the person
   * signs in again with the new address). Refused when the token is unknown, used or expired, or
   * when the address got an account meanwhile.
   */
  confirmEmailChange(tokenHash: string): Promise<EmailChangeResult> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const token = await tx.emailChangeToken.findUnique({
        where: { tokenHash },
        include: { user: true },
      });
      if (!token || token.usedAt || token.expiresAt <= now || !token.user.isActive) {
        return { status: 'invalid' as const };
      }
      if ((await tx.user.count({ where: { email: token.newEmail } })) > 0) {
        return { status: 'taken' as const };
      }
      await tx.emailChangeToken.update({ where: { id: token.id }, data: { usedAt: now } });
      const user = await tx.user.update({
        where: { id: token.userId },
        data: { email: token.newEmail },
      });
      await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      });
      return { status: 'done' as const, user, oldEmail: token.user.email };
    });
  }

  /** Sessions, tokens and the apps' data go with it (cascade). */
  async delete(
    id: string,
    beforeDelete?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<void> {
    await deleteUserRecomputingRatings(this.prisma, id, beforeDelete);
  }

  /**
   * What the platform keeps about the person (GDPR access and portability): their own records in
   * the three apps.
   */
  async export(userId: string) {
    const p = this.prisma;
    const [
      user,
      sessions,
      passkeys,
      videochat,
      likesGiven,
      blocksMade,
      reportsMade,
      sanctions,
      appeals,
      swipe,
      swipePhotos,
      swipeKeptPhotos,
      swipeLikesGiven,
      swipeMessages,
      swipeReportsMade,
      cruising,
      cruisingSpots,
      cruisingReviews,
      cruisingReportsMade,
      cruisingCheckIns,
      cruisingMessages,
      cruisingMedia,
      cruisingFavorites,
      cruisingAlerts,
      cruisingContacts,
      cruisingTimers,
      cruisingMeetups,
      cruisingMeetupsJoined,
      cruisingTrips,
      cruisingSafetyAlerts,
      cruisingAlbumGrants,
      cruisingRoomMessages,
      cruisingWinks,
      cruisingVisits,
      cruisingNotifications,
      swipeFlashes,
      swipeAvailability,
      swipeNotices,
      swipeAppeals,
      swipeLiveStreams,
      swipeLiveGuestTurns,
      swipeLiveHiddenWords,
      swipeLiveModerator,
      swipeLiveSchedules,
      swipeLiveReminders,
      swipeLiveRecordings,
      swipeArchive,
      swipeHighlights,
      centreEntries,
      centreSettings,
      centrePreferences,
      centreApps,
      centreDevices,
    ] = await Promise.all([
      p.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          name: true,
          username: true,
          birthYear: true,
          adultConfirmedAt: true,
          gender: true,
          country: true,
          avatarKey: true,
          role: true,
          locale: true,
          createdAt: true,
          updatedAt: true,
          totpEnabledAt: true,
        },
      }),
      p.session.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true, expiresAt: true, revokedAt: true, userAgent: true, ip: true },
      }),
      // Never the key or the credential's ID.
      p.passkey.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          name: true,
          deviceType: true,
          backedUp: true,
          createdAt: true,
          lastUsedAt: true,
        },
      }),
      p.videochatProfile.findUnique({
        where: { userId },
        select: {
          nickname: true,
          gender: true,
          seeking: true,
          country: true,
          language: true,
          interests: true,
          sameCountryOnly: true,
          sameLanguageOnly: true,
          adultConfirmedAt: true,
          termsVersion: true,
          termsAcceptedAt: true,
          suspendedUntil: true,
          suspensionReason: true,
          createdAt: true,
        },
      }),
      p.videochatLike.count({ where: { fromId: userId } }),
      p.videochatBlock.count({ where: { blockerId: userId } }),
      p.videochatReport.findMany({
        where: { reporterId: userId },
        orderBy: { createdAt: 'asc' },
        select: { reason: true, details: true, status: true, createdAt: true },
      }),
      p.videochatSanction.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { kind: true, reason: true, until: true, createdAt: true },
      }),
      p.videochatAppeal.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { message: true, status: true, response: true, createdAt: true },
      }),
      p.swipeProfile.findUnique({
        where: { userId },
        select: {
          nickname: true,
          gender: true,
          seeking: true,
          interests: true,
          bio: true,
          birthYear: true,
          country: true,
          ageMin: true,
          ageMax: true,
          sameCountry: true,
          emailAlerts: true,
          blurPhotos: true,
          keepArchive: true,
          adultConfirmedAt: true,
          termsVersion: true,
          termsAcceptedAt: true,
          verificationStatus: true,
          verificationSentAt: true,
          verifiedAt: true,
          suspendedUntil: true,
          suspensionReason: true,
          nowStartedToday: true,
          nowCountSince: true,
          uploadsToday: true,
          uploadsSince: true,
          profileMisses: true,
          profileMissesSince: true,
          createdAt: true,
        },
      }),
      // Photos the person deleted and the team keeps are not in this list: they are named below.
      p.swipePhoto.findMany({
        where: { ownerId: userId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { ref: true, status: true, rejectReason: true, createdAt: true },
      }),
      // Kept for the team until a case about them is decided, and at most 30 days.
      // One the owner deleted while it was LIVE (`deletedLive`) is left out until it is decided
      // (REJECTED): listing it would tell them that a case is open about it.
      p.swipePhoto.findMany({
        where: {
          ownerId: userId,
          deletedAt: { not: null },
          // Decided: the team rejected it. One that the retention of the 30 days alone rejected is not.
          OR: [
            { deletedLive: false },
            { status: 'REJECTED', rejectReason: { not: KEPT_REJECT_REASON } },
          ],
        },
        orderBy: { createdAt: 'asc' },
        select: { ref: true, deletedAt: true },
      }),
      // The people liked (a vote is about a person, not a photo); rows made for a report or a match are no like.
      p.swipePersonVote.count({ where: { voterId: userId, like: true, synthetic: false } }),
      p.swipeMessage.findMany({
        where: { senderId: userId },
        orderBy: { createdAt: 'asc' },
        // Never the Live's id: a share is only said to be one, with its empty text.
        select: { text: true, createdAt: true, flashReply: true, liveShare: true },
      }),
      p.swipeReport.findMany({
        where: { reporterId: userId },
        orderBy: { createdAt: 'asc' },
        select: { reason: true, details: true, status: true, createdAt: true },
      }),
      p.cruisingProfile.findUnique({
        where: { userId },
        select: {
          birthYear: true,
          termsVersion: true,
          acceptedAt: true,
          emailAlerts: true,
          nickname: true,
          bio: true,
          country: true,
          lookingFor: true,
          showAge: true,
          verificationStatus: true,
          verifiedAt: true,
          favoriteAlerts: true,
          favoriteEmails: true,
          healthConsentAt: true,
          prepStatus: true,
          lastTestedMonth: true,
          healthVisible: true,
          reminderMonths: true,
          showVisits: true,
          suspendedUntil: true,
          suspensionReason: true,
          createdAt: true,
        },
      }),
      // The spots stay in the directory when the account is deleted; here they are the person's.
      p.cruisingSpot.findMany({
        where: { createdById: userId },
        orderBy: { createdAt: 'asc' },
        select: {
          slug: true,
          name: true,
          type: true,
          lat: true,
          lng: true,
          countryCode: true,
          city: true,
          description: true,
          bestTimes: true,
          status: true,
          rejectReason: true,
          createdAt: true,
        },
      }),
      p.cruisingReview.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          rating: true,
          text: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          spot: { select: { slug: true } },
        },
      }),
      p.cruisingReport.findMany({
        where: { reporterId: userId },
        orderBy: { createdAt: 'asc' },
        select: { targetType: true, reason: true, details: true, status: true, createdAt: true },
      }),
      // The spot and nothing else: a check-in never holds a position.
      p.cruisingCheckIn.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          anonymous: true,
          expiresAt: true,
          createdAt: true,
          spot: { select: { slug: true } },
        },
      }),
      p.cruisingMessage.findMany({
        where: { senderId: userId },
        orderBy: { createdAt: 'asc' },
        select: { text: true, createdAt: true },
      }),
      // The list of photos and videos (refs, kinds, statuses, dates); the files stay private.
      p.cruisingMedia.findMany({
        where: { ownerId: userId },
        orderBy: { createdAt: 'asc' },
        select: {
          ref: true,
          kind: true,
          album: true,
          status: true,
          durationSeconds: true,
          createdAt: true,
        },
      }),
      p.cruisingFavorite.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true, spot: { select: { slug: true } } },
      }),
      // The alerts of the last two days: the spot and the channel, never who checked in.
      p.cruisingAlert.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { channel: true, createdAt: true, spot: { select: { slug: true } } },
      }),
      // The trusted contacts (their addresses masked: they are someone else's) and timers.
      p.cruisingTrustedContact.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { email: true, displayName: true, status: true, createdAt: true },
      }),
      p.cruisingTimer.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          endsAt: true,
          message: true,
          warnedAt: true,
          firedAt: true,
          endedAt: true,
          createdAt: true,
          spot: { select: { slug: true } },
        },
      }),
      // Meetups planned and joined, trips, and the safety alerts posted.
      p.cruisingMeetup.findMany({
        where: { hostId: userId },
        orderBy: { createdAt: 'asc' },
        select: {
          title: true,
          description: true,
          startsAt: true,
          endsAt: true,
          capacity: true,
          status: true,
          createdAt: true,
          spot: { select: { slug: true } },
        },
      }),
      p.cruisingMeetupAttendee.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          anonymous: true,
          createdAt: true,
          meetup: { select: { title: true, startsAt: true, spot: { select: { slug: true } } } },
        },
      }),
      p.cruisingTrip.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          countryCode: true,
          city: true,
          startsOn: true,
          endsOn: true,
          listed: true,
          createdAt: true,
        },
      }),
      p.cruisingSafetyAlert.findMany({
        where: { posterId: userId },
        orderBy: { createdAt: 'asc' },
        select: {
          kind: true,
          note: true,
          expiresAt: true,
          createdAt: true,
          spot: { select: { slug: true } },
        },
      }),
      // Who I shared my private album with, and what I wrote in city rooms (7 days).
      p.cruisingAlbumGrant.findMany({
        where: { ownerId: userId },
        orderBy: { createdAt: 'asc' },
        select: {
          createdAt: true,
          grantee: { select: { cruisingProfile: { select: { nickname: true } } } },
        },
      }),
      p.cruisingRoomMessage.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { countryCode: true, citySlug: true, text: true, createdAt: true },
      }),
      // The winks sent and the profiles visited (when, never whose: they are other
      // people), and the notification centre (ids only).
      p.cruisingWink.findMany({
        where: { senderId: userId },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      p.cruisingProfileView.findMany({
        where: { viewerId: userId },
        orderBy: { seenAt: 'asc' },
        select: { day: true, seenAt: true },
      }),
      // Cruising's entries of the shared notification centre (the old table is no longer written).
      p.notification.findMany({
        where: { userId, app: 'CRUISING' },
        orderBy: { createdAt: 'asc' },
        select: { kind: true, data: true, readAt: true, createdAt: true },
      }),
      p.swipeFlash.findMany({
        where: { ownerId: userId },
        orderBy: { createdAt: 'asc' },
        select: {
          ref: true,
          viewMode: true,
          audience: true,
          status: true,
          createdAt: true,
          expiresAt: true,
          endedAt: true,
          endReason: true,
          hiddenCause: true,
          altText: true,
          stickers: true,
          ...PLACE_EXPORT_SELECT,
        },
      }),
      // The person's own availability, if one is on: never the choices, never the team's marks.
      // Only one that is still on: expiry is enforced on every read, and a row the job has not
      // deleted yet is not the person's availability any more.
      p.swipeAvailability.findUnique({
        where: { userId, expiresAt: { gt: new Date() } },
        select: { cityId: true, intention: true, line: true, startedAt: true, expiresAt: true },
      }),
      p.swipeModerationNotice.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          kind: true,
          flashRef: true,
          reason: true,
          ruleText: true,
          automatic: true,
          facts: true,
          reversedAt: true,
          createdAt: true,
          appealUntil: true,
        },
      }),
      p.swipeAppeal.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          message: true,
          status: true,
          answer: true,
          createdAt: true,
          reviewedAt: true,
        },
      }),
      // The Live broadcasts the person hosted (metadata only: nothing of a Live is recorded).
      p.swipeLiveStream.findMany({
        // A practice is never listed, the running one included: nothing of it is kept.
        where: { hostId: userId, status: { not: 'PRACTICE' } },
        orderBy: { startedAt: 'asc' },
        select: {
          id: true,
          title: true,
          audience: true,
          status: true,
          startedAt: true,
          endedAt: true,
          viewerCount: true,
          peakViewers: true,
          watchers: true,
          hearts: true,
          comments: true,
          newMatches: true,
          endReason: true,
        },
      }),
      // The turns the person was on camera next to a host: who and when, nothing of the picture or the
      // voice. A turn that was refused never reached the screen and is left out.
      p.swipeLiveGuest.findMany({
        // An open turn has no cause, and in SQL a null is not "different from REFUSED".
        where: { userId, OR: [{ endCause: null }, { endCause: { not: 'REFUSED' } }] },
        orderBy: { startedAt: 'asc' },
        select: { streamId: true, startedAt: true, endedAt: true, endCause: true },
      }),
      // The words the person hides from the comments of their Lives: their own text, and the date.
      p.swipeLiveHiddenWord.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { word: true, createdAt: true },
      }),
      // The Lives where a host named the person a moderator: which Live and when, never who named them.
      p.swipeLiveAttendance.findMany({
        where: { userId, moderatorAt: { not: null } },
        orderBy: [{ moderatorAt: 'asc' }, { streamId: 'asc' }],
        select: { streamId: true, moderatorAt: true },
      }),
      // The cards of Lives to come that the person made (their own text and time).
      p.swipeLiveSchedule.findMany({
        where: { hostId: userId, liveId: null },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        select: { title: true, startsAt: true },
      }),
      // The reminders the person asked: when, and the Live's time; never whose Live it is.
      p.swipeLiveReminder.findMany({
        where: { userId, schedule: { liveId: null } },
        orderBy: [{ createdAt: 'asc' }, { scheduleId: 'asc' }],
        select: { createdAt: true, schedule: { select: { startsAt: true } } },
      }),
      // The recordings of their own Lives that they keep: dates, length, size and expiry; never the file.
      p.swipeLiveRecording.findMany({
        // A held one is left out, as a held Flash is: the person is not shown what the team holds.
        where: { hostId: userId, deletedAt: null, heldAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          streamId: true,
          createdAt: true,
          endedAt: true,
          durationS: true,
          sizeBytes: true,
          expiresAt: true,
        },
      }),
      // The archive: the person's own ended Flashes they keep, never a file or another
      // person's id, with the names of the Destacados each is in.
      p.swipeFlash.findMany({
        where: { ownerId: userId, archivedAt: { not: null } },
        orderBy: { archivedAt: 'asc' },
        select: {
          ref: true,
          createdAt: true,
          endedAt: true,
          archivedAt: true,
          viewMode: true,
          audience: true,
          altText: true,
          ...PLACE_EXPORT_SELECT,
          highlightItems: { select: { highlight: { select: { title: true } } } },
        },
      }),
      p.swipeHighlight.findMany({
        where: { ownerId: userId },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: {
          title: true,
          position: true,
          createdAt: true,
          items: {
            orderBy: [{ position: 'asc' }, { flashId: 'asc' }],
            select: { flash: { select: { ref: true } } },
          },
        },
      }),
      // The shared notification centre: the entries (ids and counts, never a text), the settings,
      // the choices that differ from the defaults, each app's push switch and the devices (never
      // an endpoint or a key).
      p.notification.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { app: true, kind: true, data: true, readAt: true, createdAt: true },
      }),
      p.notificationSettings.findUnique({
        where: { userId },
        select: {
          timeZone: true,
          quietEnabled: true,
          quietFrom: true,
          quietTo: true,
          dailyLimit: true,
        },
      }),
      p.notificationPreference.findMany({
        where: { userId },
        orderBy: [{ app: 'asc' }, { kind: 'asc' }],
        select: { app: true, kind: true, centre: true, push: true },
      }),
      p.notificationAppSetting.findMany({
        where: { userId },
        orderBy: { app: 'asc' },
        select: { app: true, pushOn: true },
      }),
      p.pushSubscription.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          originApp: true,
          appHost: true,
          locale: true,
          createdAt: true,
          lastAcceptedAt: true,
        },
      }),
    ]);
    // The Flashes the person opened that they could open now (never who opened theirs, never a time).
    const swipeFlashesOpened = swipe ? await this.openedFlashes(userId, swipe) : [];
    const swipeReactionsGiven = swipe ? await this.reactionsGiven(userId, swipe) : [];
    const swipeAnswersGiven = swipe ? await this.answersGiven(userId, swipe) : [];
    const swipeMentionedIn = swipe ? await this.mentionedIn(userId) : 0;
    // what the three 18+ apps share (never the verification photo).
    const blockSelect = {
      where: { blockerId: userId },
      orderBy: { createdAt: 'asc' as const },
      select: { blockedId: true, sourceApp: true, createdAt: true },
    };
    const [adultVerification, adultSuspensions, adultBlocks, adultLinks] = await Promise.all([
      p.adultVerification.findUnique({
        where: { userId },
        select: {
          status: true,
          method: true,
          sourceApp: true,
          note: true,
          sentAt: true,
          decidedAt: true,
          withdrawnAt: true,
          createdAt: true,
        },
      }),
      p.adultSuspension.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          category: true,
          sourceApp: true,
          reason: true,
          until: true,
          createdAt: true,
          liftedAt: true,
        },
      }),
      Promise.all([
        p.cruisingBlock.findMany(blockSelect),
        p.swipeBlock.findMany(blockSelect),
        p.videochatBlock.findMany(blockSelect),
      ]),
      // The "Also on" switches that are on: the app, when and the version of the text.
      p.adultLinkSetting.findMany({
        where: { userId },
        orderBy: { app: 'asc' },
        select: { app: true, enabledAt: true, textVersion: true },
      }),
    ]);
    // A block is in the three tables: one row per person blocked, with the app it was made in.
    const blocks = new Map<string, { sourceApp: string | null; createdAt: Date }>();
    for (const row of adultBlocks.flat()) {
      const seen = blocks.get(row.blockedId);
      if (!seen || (!seen.sourceApp && row.sourceApp)) {
        blocks.set(row.blockedId, { sourceApp: row.sourceApp, createdAt: row.createdAt });
      }
    }
    return {
      user,
      sessions,
      passkeys,
      videochat: videochat
        ? {
            profile: videochat,
            likesGiven,
            blocksMade,
            reportsMade,
            sanctions,
            appeals,
          }
        : null,
      swipe:
        swipe ||
        swipeFlashes.length > 0 ||
        swipeFlashesOpened.length > 0 ||
        swipeReactionsGiven.length > 0 ||
        swipeAnswersGiven.length > 0 ||
        swipeMentionedIn > 0 ||
        swipeAvailability ||
        swipeNotices.length > 0 ||
        swipeAppeals.length > 0 ||
        swipeLiveStreams.length > 0 ||
        swipeLiveGuestTurns.length > 0 ||
        swipeLiveHiddenWords.length > 0 ||
        swipeLiveModerator.length > 0 ||
        swipeLiveSchedules.length > 0 ||
        swipeLiveReminders.length > 0 ||
        swipeLiveRecordings.length > 0 ||
        swipeArchive.length > 0 ||
        swipeHighlights.length > 0
          ? {
              profile: swipe,
              photos: swipePhotos,
              photosKeptAfterDeletion: swipeKeptPhotos,
              likesGiven: swipeLikesGiven,
              messagesSent: swipeMessages,
              reportsMade: swipeReportsMade,
              flashes: exportedFlashes(swipeFlashes),
              flashesOpened: swipeFlashesOpened,
              reactionsGiven: swipeReactionsGiven,
              answersGiven: swipeAnswersGiven,
              flashMentionsOfMe: swipeMentionedIn,
              availability: swipeAvailability,
              notices: swipeNotices,
              appeals: swipeAppeals,
              liveStreams: swipeLiveStreams,
              liveGuestTurns: swipeLiveGuestTurns.map((turn) => ({
                liveId: turn.streamId,
                start: turn.startedAt,
                end: turn.endedAt,
                cause: turn.endCause?.toLowerCase() ?? null,
              })),
              liveHiddenWords: swipeLiveHiddenWords.map((entry) => ({
                word: entry.word,
                date: entry.createdAt,
              })),
              liveModerator: swipeLiveModerator.map((row) => ({
                liveId: row.streamId,
                date: row.moderatorAt,
              })),
              liveSchedules: swipeLiveSchedules.map((row) => ({
                title: row.title,
                startsAt: row.startsAt,
              })),
              liveReminders: swipeLiveReminders.map((row) => ({
                askedAt: row.createdAt,
                startsAt: row.schedule.startsAt,
              })),
              liveRecordings: swipeLiveRecordings.map((row) => ({
                id: row.id,
                liveId: row.streamId,
                startedAt: row.createdAt,
                endedAt: row.endedAt,
                durationS: row.durationS,
                sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
                expiresAt: row.expiresAt,
              })),
              archive: swipeArchive.map(
                ({
                  highlightItems,
                  placeKey,
                  placeName,
                  placeKind,
                  placeLat,
                  placeLon,
                  ...flash
                }) => ({
                  ...flash,
                  place: exportedPlace({ placeKey, placeName, placeKind, placeLat, placeLon }),
                  flashHighlights: highlightItems.map((item) => item.highlight.title),
                }),
              ),
              flashHighlights: swipeHighlights.map(({ items, ...highlight }) => ({
                ...highlight,
                flashRefs: items.map((item) => item.flash.ref),
              })),
            }
          : null,
      cruising: cruising
        ? {
            profile: cruising,
            spotsProposed: cruisingSpots,
            reviews: cruisingReviews,
            reportsMade: cruisingReportsMade,
            checkIns: cruisingCheckIns,
            messagesSent: cruisingMessages,
            media: cruisingMedia,
            favorites: cruisingFavorites,
            alerts: cruisingAlerts,
            trustedContacts: cruisingContacts.map((contact) => ({
              ...contact,
              email: maskEmail(contact.email),
            })),
            timers: cruisingTimers,
            meetupsPlanned: cruisingMeetups,
            meetupsJoined: cruisingMeetupsJoined,
            trips: cruisingTrips,
            safetyAlerts: cruisingSafetyAlerts,
            albumSharedWith: cruisingAlbumGrants.map((grant) => ({
              nickname: grant.grantee.cruisingProfile?.nickname ?? null,
              createdAt: grant.createdAt,
            })),
            roomMessages: cruisingRoomMessages,
            winksSent: cruisingWinks,
            profilesVisited: cruisingVisits,
            notifications: cruisingNotifications,
          }
        : null,
      calls: await this.callsExport(userId),
      notificationCentre: {
        notifications: centreEntries,
        settings: centreSettings,
        preferences: centrePreferences,
        apps: centreApps,
        devices: centreDevices,
      },
      adult:
        adultVerification || adultSuspensions.length > 0 || blocks.size > 0 || adultLinks.length > 0
          ? {
              verification: adultVerification,
              suspensions: adultSuspensions,
              blocks: [...blocks.values()],
              links: adultLinks,
            }
          : null,
    };
  }

  /**
   * The person's video calls of the log's 30 days: the app, their role, the other person's name in
   * that app now (null when the account is gone or a block exists in either direction), when it
   * started and was answered, and how it ended **as `shownEnd` says with the clock**: a caller never
   * reads why a call was not answered and sees a call still ringing for them as open, a callee reads
   * no call that was never rung, and a block or a suspension is a generic end.
   */
  private async callsExport(userId: string, now = new Date()) {
    const p = this.prisma;
    const rows = await this.callLog.callsOf(userId, now);
    if (rows.length === 0) return [];
    const others = [
      ...new Set(rows.map((row) => (row.callerId === userId ? row.calleeId : row.callerId))),
    ];
    const pairs = {
      OR: [
        { blockerId: userId, blockedId: { in: others } },
        { blockedId: userId, blockerId: { in: others } },
      ],
    };
    const blockTables = await Promise.all([
      p.cruisingBlock.findMany({ where: pairs, select: { blockerId: true, blockedId: true } }),
      p.swipeBlock.findMany({ where: pairs, select: { blockerId: true, blockedId: true } }),
      p.videochatBlock.findMany({ where: pairs, select: { blockerId: true, blockedId: true } }),
    ]);
    const blocked = new Set(
      blockTables.flat().map((row) => (row.blockerId === userId ? row.blockedId : row.blockerId)),
    );
    const nameSelect = {
      where: { userId: { in: others } },
      select: { userId: true, nickname: true },
    };
    const [swipeNames, cruisingNames, accounts] = await Promise.all([
      p.swipeProfile.findMany(nameSelect),
      p.cruisingProfile.findMany(nameSelect),
      p.user.findMany({ where: { id: { in: others } }, select: { id: true } }),
    ]);
    const names = {
      SWIPE: new Map(swipeNames.map((row) => [row.userId, row.nickname])),
      CRUISING: new Map(cruisingNames.map((row) => [row.userId, row.nickname])),
    };
    const alive = new Set(accounts.map((row) => row.id));
    const items = [];
    for (const row of rows) {
      const role = roleOf(row, userId);
      if (!role || (row.app !== 'SWIPE' && row.app !== 'CRUISING')) continue;
      const shown = shownEnd(row, role, now);
      if (!shown) continue;
      const otherId = role === 'CALLER' ? row.calleeId : row.callerId;
      const visible = alive.has(otherId) && !blocked.has(otherId);
      items.push({
        app: row.app,
        role,
        with: visible ? (names[row.app].get(otherId) ?? null) : null,
        startedAt: row.createdAt,
        answeredAt: row.answeredAt,
        endedAt: shown.endedAt,
        endReason: shown.endReason,
      });
    }
    return items;
  }

  /**
   * What the person opened: the other people's Flashes whose file was served to them and that the
   * predicate of opening still lets them open (an `ONCE` one they saw included). A hidden, held,
   * blocked or ended one is not here, and looks like any other that is missing; there is no time,
   * and nothing about who opened theirs.
   */
  private async openedFlashes(
    userId: string,
    profile: Parameters<typeof circleViewerOf>[1],
    now = new Date(),
  ) {
    const viewer = circleViewerOf(userId, profile, now);
    const rows = await this.prisma.swipeFlashView.findMany({
      where: {
        viewerId: userId,
        servedAt: { not: null },
        flash: viewableFlashWhere(viewer, now, 'INCLUDE'),
      },
      orderBy: [{ flash: { createdAt: 'asc' } }, { flashId: 'asc' }],
      select: {
        viewerName: true,
        flash: {
          select: {
            ref: true,
            viewMode: true,
            audience: true,
            owner: { select: { swipeProfile: { select: { nickname: true } } } },
          },
        },
      },
    });
    return rows.map((row) => ({
      ref: row.flash.ref,
      author: row.flash.owner.swipeProfile?.nickname ?? null,
      viewMode: row.flash.viewMode,
      audience: row.flash.audience,
      openedAs: row.viewerName,
    }));
  }

  /**
   * The reactions the person gave: the Flash's reference and the kind, only for the Flashes the
   * predicate of opening still lets them open (as `openedFlashes`): a hidden, held, blocked or
   * ended one is not here and looks like any other that is missing. No time, nothing about who
   * reacted to theirs.
   */
  private async reactionsGiven(
    userId: string,
    profile: Parameters<typeof circleViewerOf>[1],
    now = new Date(),
  ) {
    const viewer = circleViewerOf(userId, profile, now);
    const rows = await this.prisma.swipeFlashReaction.findMany({
      where: { userId, flash: viewableFlashWhere(viewer, now, 'INCLUDE') },
      orderBy: [{ flash: { createdAt: 'asc' } }, { flashId: 'asc' }],
      select: { kind: true, flash: { select: { ref: true } } },
    });
    return rows.map((row) => ({ flashRef: row.flash.ref, kind: row.kind }));
  }

  /**
   * The answers the person gave, under the test of `reactionsGiven` (only Flashes they may still
   * open): the question and the answer, never a withdrawn one, no time, nothing about who else
   * answered.
   */
  private async answersGiven(
    userId: string,
    profile: Parameters<typeof circleViewerOf>[1],
    now = new Date(),
  ) {
    const viewer = circleViewerOf(userId, profile, now);
    const rows = await this.prisma.swipeFlashAnswer.findMany({
      where: {
        viewerId: userId,
        withdrawn: false,
        flash: viewableFlashWhere(viewer, now, 'INCLUDE'),
      },
      orderBy: [{ flash: { createdAt: 'asc' } }, { flashId: 'asc' }, { stickerId: 'asc' }],
      select: {
        stickerId: true,
        choice: true,
        text: true,
        flash: { select: { ref: true, stickers: true } },
      },
    });
    return rows.flatMap((row) => {
      const sticker = readStored(row.flash.stickers).find((entry) => entry.id === row.stickerId);
      if (!sticker || sticker.type === 'MENTION') return [];
      return [
        {
          flashRef: row.flash.ref,
          kind: sticker.type,
          prompt: sticker.prompt,
          ...(sticker.type === 'POLL' ? { options: sticker.options } : {}),
          ...(row.text === null ? { choice: row.choice } : { text: row.text }),
        },
      ];
    });
  }

  /** How many Flashes mention the person: a count only, never who wrote them or which. */
  private async mentionedIn(userId: string): Promise<number> {
    const found = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n
      FROM swipe_flashes WHERE stickers @> ${JSON.stringify([{ userId }])}::jsonb`;
    return Number(found[0]?.n ?? 0);
  }

  /** The caller's own account activity (`account.*`), newest first. */
  ownActivity(userId: string, take: number) {
    return this.prisma.activityLog.findMany({
      where: { actorId: userId, action: { startsWith: 'account.' } },
      orderBy: { createdAt: 'desc' },
      take,
      select: { action: true, createdAt: true, details: true },
    });
  }

  /**
   * How much of each app the person uses (the account site's "Your apps"): whether
   * they have a profile in each, read only.
   */
  async appsUsage(userId: string) {
    const [videochat, swipe, cruising] = await Promise.all([
      this.prisma.videochatProfile.count({ where: { userId } }),
      this.prisma.swipeProfile.count({ where: { userId } }),
      this.prisma.cruisingProfile.count({ where: { userId } }),
    ]);
    return { videochat, swipe, cruising };
  }
}

/**
 * The person's Flashes for the export, as `GET /swipe/flashes/mine` tells them: the status the
 * author is told (`authorStatus`) and only the ones still listed (`authorSees`). The cause of a
 * hide is read to decide that and is not exported. Nothing about who opened or reacted.
 */
function exportedFlashes(
  flashes: {
    ref: string;
    viewMode: string;
    audience: string;
    status: FlashStatus;
    createdAt: Date;
    expiresAt: Date;
    endedAt: Date | null;
    endReason: FlashEndReason | null;
    hiddenCause: FlashHiddenCause | null;
    placeKey: string | null;
    placeName: string | null;
    placeKind: string | null;
    placeLat: number | null;
    placeLon: number | null;
    altText: string | null;
    stickers: unknown;
  }[],
  now = new Date(),
) {
  return flashes
    .filter((flash) => authorSees(flash, now))
    .map(
      ({
        hiddenCause,
        placeKey,
        placeName,
        placeKind,
        placeLat,
        placeLon,
        stickers,
        ...flash
      }) => ({
        ...flash,
        // What the person put on it: the questions and options, and how many people they mentioned
        // (never who).
        stickers: readStored(stickers).flatMap((entry) =>
          entry.type === 'MENTION'
            ? []
            : [
                {
                  type: entry.type,
                  prompt: entry.prompt,
                  ...(entry.type === 'POLL' ? { options: entry.options } : {}),
                  ...(entry.type === 'SLIDER' ? { emoji: entry.emoji } : {}),
                },
              ],
        ),
        mentions: readStored(stickers).filter((entry) => entry.type === 'MENTION').length,
        status: authorStatus({ ...flash, hiddenCause }, now),
        place: exportedPlace({ placeKey, placeName, placeKind, placeLat, placeLon }),
      }),
    );
}
