const express = require('express');
const router = express.Router();
const Booking = require('../models/Booking');
const Property = require('../models/Property');
const Student = require('../models/Student');
const Landlord = require('../models/Landlord');
const Payment = require('../models/Payment');
const Notification = require('../models/Notification');
const { protect, studentOnly } = require('../middleware/auth');

const BLOCKING_BOOKING_STATUSES = ['pending', 'confirmed', 'requested', 'approved', 'accepted'];

const parseDateOnly = (value) => {
    if (typeof value !== 'string') {
        return null;
    }

    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) {
        return null;
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));

    if (
        parsed.getUTCFullYear() !== year ||
        parsed.getUTCMonth() !== month - 1 ||
        parsed.getUTCDate() !== day
    ) {
        return null;
    }

    return parsed;
};

const formatDateOnly = (value) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString().split('T')[0];
};

const getTodayUtcStart = () => {
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    return today;
};

const markExpiredConfirmedBookings = async (scope = {}) => {
    const today = getTodayUtcStart();
    await Booking.updateMany(
        {
            ...scope,
            status: 'confirmed',
            checkOut: { $lt: today }
        },
        { $set: { status: 'completed' } }
    );
};

const normalizeMoneyAmount = (value) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return 0;
    }
    return parsed;
};

const getBookingOverlapQuery = (checkInDate, checkOutDate) => ({
    checkIn: { $lte: checkOutDate },
    $or: [
        { checkOut: { $exists: false } },
        { checkOut: null },
        { checkOut: { $gte: checkInDate } }
    ]
});

const findBookingConflicts = async ({
    propertyId,
    studentId,
    checkInDate,
    checkOutDate,
    excludeBookingId
}) => {
    const overlapQuery = getBookingOverlapQuery(checkInDate, checkOutDate);
    const exclusionQuery = excludeBookingId ? { _id: { $ne: excludeBookingId } } : {};
    const blockingStatusQuery = { status: { $in: BLOCKING_BOOKING_STATUSES } };

    const [propertyConflict, studentConflict] = await Promise.all([
        Booking.findOne({
            ...exclusionQuery,
            ...blockingStatusQuery,
            propertyId,
            ...overlapQuery
        }).select('_id'),
        studentId
            ? Booking.findOne({
                ...exclusionQuery,
                ...blockingStatusQuery,
                studentId,
                ...overlapQuery
            }).select('_id')
            : Promise.resolve(null)
    ]);

    return {
        propertyConflict,
        studentConflict
    };
};

const buildPaymentSchedule = ({ property, checkInDate, today }) => {
    const depositAmount = normalizeMoneyAmount(property?.deposit);
    const monthlyRent = normalizeMoneyAmount(property?.rent);
    const startsToday = checkInDate.getTime() === today.getTime();

    return {
        depositAmount,
        monthlyRent,
        dueNow: depositAmount + (startsToday ? monthlyRent : 0),
        dueAtLeaseStart: startsToday ? 0 : monthlyRent,
        startsToday
    };
};

const createBookingPaymentRecords = async ({
    booking,
    paymentSchedule,
    checkInDate
}) => {
    const now = new Date();
    const paymentRows = [];

    if (paymentSchedule.depositAmount > 0) {
        paymentRows.push({
            studentId: booking.studentId,
            landlordId: booking.landlordId,
            bookingId: booking._id,
            propertyId: booking.propertyId,
            type: 'deposit',
            amount: paymentSchedule.depositAmount,
            status: 'completed',
            paymentDate: now,
            dueDate: now,
            paymentMethod: 'online',
            description: 'Security deposit for booking'
        });
    }

    if (paymentSchedule.monthlyRent > 0) {
        if (paymentSchedule.startsToday) {
            paymentRows.push({
                studentId: booking.studentId,
                landlordId: booking.landlordId,
                bookingId: booking._id,
                propertyId: booking.propertyId,
                type: 'rent',
                amount: paymentSchedule.monthlyRent,
                status: 'completed',
                paymentDate: now,
                dueDate: checkInDate,
                paymentMethod: 'online',
                description: 'First month rent payment'
            });
        } else {
            paymentRows.push({
                studentId: booking.studentId,
                landlordId: booking.landlordId,
                bookingId: booking._id,
                propertyId: booking.propertyId,
                type: 'rent',
                amount: paymentSchedule.monthlyRent,
                status: 'pending',
                dueDate: checkInDate,
                paymentMethod: 'online',
                description: 'First month rent due on lease start'
            });
        }
    }

    if (paymentRows.length > 0) {
        await Payment.insertMany(paymentRows);
    }
};

const isDeclinedStatus = (status) => status === 'cancelled' || status === 'rejected';

const createRefundsForDeclinedBooking = async (booking) => {
    const existingRefund = await Payment.findOne({
        bookingId: booking._id,
        type: 'refund'
    }).select('_id');

    if (existingRefund) {
        return;
    }

    const refundablePayments = await Payment.find({
        bookingId: booking._id,
        studentId: booking.studentId,
        type: { $in: ['deposit', 'rent'] },
        status: 'completed'
    });

    if (refundablePayments.length > 0) {
        const now = new Date();
        const refundRows = refundablePayments.map((payment) => ({
            studentId: payment.studentId,
            landlordId: payment.landlordId || booking.landlordId,
            bookingId: booking._id,
            propertyId: booking.propertyId,
            type: 'refund',
            amount: payment.amount,
            status: 'completed',
            paymentDate: now,
            paymentMethod: 'online',
            description: `Refund for declined booking (${payment.type})`
        }));

        await Payment.insertMany(refundRows);
        await Payment.updateMany(
            { _id: { $in: refundablePayments.map((payment) => payment._id) } },
            { $set: { status: 'refunded' } }
        );
    }

    await Payment.updateMany(
        {
            bookingId: booking._id,
            studentId: booking.studentId,
            type: { $in: ['deposit', 'rent'] },
            status: 'pending'
        },
        {
            $set: {
                status: 'failed'
            }
        }
    );
};

// @route   GET /api/bookings
// @desc    Get user's bookings
// @access  Private
router.get('/', protect, async (req, res) => {
    try {
        let query = {};

        if (req.user.userType === 'student') {
            const student = await Student.findOne({ userId: req.user._id });
            if (!student) {
                return res.json({ success: true, data: [] });
            }
            query.studentId = student._id;
        } else if (req.user.userType === 'landlord') {
            const landlord = await Landlord.findOne({ userId: req.user._id });
            if (!landlord) {
                return res.json({ success: true, data: [] });
            }
            query.landlordId = landlord._id;
        }

        await markExpiredConfirmedBookings(query);

        const bookings = await Booking.find(query)
            .populate({
                path: 'studentId',
                populate: {
                    path: 'userId',
                    select: 'name email avatar'
                }
            })
            .populate('propertyId')
            .populate({
                path: 'landlordId',
                populate: {
                    path: 'userId',
                    select: 'name email'
                }
            })
            .sort('-createdAt');

        res.json({
            success: true,
            data: bookings
        });
    } catch (error) {
        console.error('Get bookings error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});
// @route   GET /api/bookings/availability/:propertyId
// @desc    Get unavailable dates for a property
// @access  Public
router.get('/availability/:propertyId', async (req, res) => {
    try {
        const today = getTodayUtcStart();

        const bookings = await Booking.find({
            propertyId: req.params.propertyId,
            status: { $in: BLOCKING_BOOKING_STATUSES },
            $or: [
                { checkOut: { $exists: false } },
                { checkOut: null },
                { checkOut: { $gte: today } } // Includes ongoing and future bookings
            ]
        }).select('checkIn checkOut');

        const todayKey = formatDateOnly(today);
        const openEndedMax = new Date(today);
        openEndedMax.setUTCFullYear(openEndedMax.getUTCFullYear() + 5);
        const openEndedMaxKey = formatDateOnly(openEndedMax);

        const blockedDates = bookings
            .map((booking) => {
                const startKey = formatDateOnly(booking.checkIn);
                const endKey = formatDateOnly(booking.checkOut) || openEndedMaxKey;

                if (!startKey || !endKey) {
                    return null;
                }

                return {
                    start: startKey < todayKey ? todayKey : startKey,
                    end: endKey
                };
            })
            .filter((range) => range && range.start <= range.end);

        res.json({ success: true, data: blockedDates });
    } catch (error) {
        console.error('Get availability error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// @route   POST /api/bookings/check
// @desc    Validate booking dates for property + student overlap and return payment schedule
// @access  Private (Student)
router.post('/check', protect, studentOnly, async (req, res) => {
    try {
        const { propertyId, checkIn, checkOut } = req.body;
        const checkInDate = parseDateOnly(checkIn);
        const checkOutDate = parseDateOnly(checkOut);

        if (!propertyId) {
            return res.status(400).json({ success: false, message: 'Property ID is required' });
        }
        if (!checkInDate || !checkOutDate) {
            return res.status(400).json({ success: false, message: 'Valid check-in and check-out dates are required' });
        }
        if (checkOutDate <= checkInDate) {
            return res.status(400).json({ success: false, message: 'Check-out date must be after check-in date' });
        }

        const today = getTodayUtcStart();
        if (checkInDate < today) {
            return res.status(400).json({ success: false, message: 'Check-in date cannot be in the past' });
        }

        const property = await Property.findById(propertyId);
        if (!property) {
            return res.status(404).json({ success: false, message: 'Property not found' });
        }

        const student = await Student.findOne({ userId: req.user._id });
        if (!student) {
            return res.status(404).json({ success: false, message: 'Student profile not found' });
        }

        await markExpiredConfirmedBookings({ studentId: student._id });

        const { propertyConflict, studentConflict } = await findBookingConflicts({
            propertyId,
            studentId: student._id,
            checkInDate,
            checkOutDate
        });

        if (propertyConflict) {
            return res.status(409).json({
                success: false,
                message: 'Selected dates are unavailable. This property already has a booking for that period.'
            });
        }

        if (studentConflict) {
            return res.status(409).json({
                success: false,
                message: 'You already have another booking for the selected period. Please choose non-overlapping dates.'
            });
        }

        const paymentSchedule = buildPaymentSchedule({
            property,
            checkInDate,
            today
        });

        res.json({
            success: true,
            data: {
                canBook: true,
                paymentSchedule
            }
        });
    } catch (error) {
        console.error('Check booking error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// @route   POST /api/bookings
// @desc    Create booking
// @access  Private (Student)
router.post('/', protect, studentOnly, async (req, res) => {
    try {
        const { propertyId, checkIn, checkOut, guests, guestName, guestEmail, guestPhone } = req.body;
        const checkInDate = parseDateOnly(checkIn);
        const checkOutDate = parseDateOnly(checkOut);

        if (!checkInDate) {
            return res.status(400).json({ success: false, message: 'Valid check-in date is required' });
        }
        if (!checkOutDate) {
            return res.status(400).json({ success: false, message: 'Valid check-out date is required' });
        }
        if (checkOutDate <= checkInDate) {
            return res.status(400).json({ success: false, message: 'Check-out date must be after check-in date' });
        }

        const today = getTodayUtcStart();
        if (checkInDate < today) {
            return res.status(400).json({ success: false, message: 'Check-in date cannot be in the past' });
        }

        const property = await Property.findById(propertyId);
        if (!property) {
            return res.status(404).json({ success: false, message: 'Property not found' });
        }

        const student = await Student.findOne({ userId: req.user._id });
        if (!student) {
            return res.status(404).json({ success: false, message: 'Student profile not found' });
        }

        await markExpiredConfirmedBookings({ studentId: student._id });

        const { propertyConflict, studentConflict } = await findBookingConflicts({
            propertyId,
            studentId: student._id,
            checkInDate,
            checkOutDate
        });

        if (propertyConflict) {
            return res.status(409).json({
                success: false,
                message: 'Selected dates are unavailable. This property already has a booking for that period.'
            });
        }

        if (studentConflict) {
            return res.status(409).json({
                success: false,
                message: 'You already have another booking for the selected period. Please choose non-overlapping dates.'
            });
        }

        const paymentSchedule = buildPaymentSchedule({
            property,
            checkInDate,
            today
        });

        const booking = await Booking.create({
            studentId: student._id,
            propertyId,
            landlordId: property.landlordId,
            checkIn: checkInDate,
            checkOut: checkOutDate,
            guests,
            guestName: guestName || req.user.name,
            guestEmail: guestEmail || req.user.email,
            guestPhone,
            totalAmount: paymentSchedule.dueNow
        });

        await createBookingPaymentRecords({
            booking,
            paymentSchedule,
            checkInDate
        });

        // Create notification for landlord
        const landlord = await Landlord.findById(property.landlordId);

        if (landlord) {
            await Notification.create({
                userId: landlord.userId,
                type: 'booking',
                title: 'New Booking Request',
                message: `New booking request for ${property.title} from ${req.user.name}`,
                actionUrl: `/bookings/${booking._id}`
            });
        }

        res.status(201).json({
            success: true,
            data: booking,
            paymentSchedule
        });
    } catch (error) {
        console.error('Create booking error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// @route   PUT /api/bookings/:id
// @desc    Update booking status
// @access  Private
router.put('/:id', protect, async (req, res) => {
    try {
        const { status, notes } = req.body;
        const booking = await Booking.findById(req.params.id);

        if (!booking) {
            return res.status(404).json({ success: false, message: 'Booking not found' });
        }

        let isAuthorized = req.user.userType === 'admin';
        if (!isAuthorized && req.user.userType === 'student') {
            const student = await Student.findOne({ userId: req.user._id });
            isAuthorized = !!student && booking.studentId.equals(student._id);
        }
        if (!isAuthorized && req.user.userType === 'landlord') {
            const landlord = await Landlord.findOne({ userId: req.user._id });
            isAuthorized = !!landlord && booking.landlordId.equals(landlord._id);
        }

        if (!isAuthorized) {
            return res.status(403).json({ success: false, message: 'Not authorized to update this booking' });
        }

        const previousStatus = booking.status;

        if (status === 'confirmed') {
            await markExpiredConfirmedBookings({ studentId: booking.studentId });

            const bookingEnd = booking.checkOut || booking.checkIn;
            const conflictingConfirmedBooking = await Booking.findOne({
                _id: { $ne: booking._id },
                studentId: booking.studentId,
                status: 'confirmed',
                checkIn: { $lte: bookingEnd },
                $or: [
                    { checkOut: { $exists: false } },
                    { checkOut: null },
                    { checkOut: { $gte: booking.checkIn } }
                ]
            });

            if (conflictingConfirmedBooking) {
                return res.status(409).json({
                    success: false,
                    message: 'This student already has another active/overlapping confirmed booking.'
                });
            }

            // Atomically confirm only if status hasn't changed since we read it.
            // This prevents the same booking from being double-confirmed. A narrow
            // race between the overlap check above and this update is still possible
            // but would require MongoDB transactions (replica set) to fully close.
            const updated = await Booking.findOneAndUpdate(
                { _id: booking._id, status: previousStatus },
                { status: 'confirmed', ...(notes !== undefined ? { notes } : {}) },
                { new: true }
            );
            if (!updated) {
                return res.status(409).json({ success: false, message: 'Booking was modified concurrently. Please retry.' });
            }

            booking.status = 'confirmed';
            if (notes !== undefined) booking.notes = notes;
        } else {
            if (status) booking.status = status;
            if (notes !== undefined) booking.notes = notes;
            await booking.save();
        }

        const isLandlordDecline =
            req.user.userType === 'landlord' &&
            status &&
            isDeclinedStatus(status) &&
            !isDeclinedStatus(previousStatus);

        if (isLandlordDecline) {
            await createRefundsForDeclinedBooking(booking);
        }

        // Notify student of status change
        const student = await Student.findById(booking.studentId);
        if (student) {
            await Notification.create({
                userId: student.userId,
                type: 'booking',
                title: 'Booking Update',
                message: `Your booking status has been updated to: ${status || booking.status}`,
                actionUrl: `/bookings/${booking._id}`
            });
        }

        res.json({
            success: true,
            data: booking
        });
    } catch (error) {
        console.error('Update booking error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// @route   DELETE /api/bookings/:id
// @desc    Cancel booking
// @access  Private
router.delete('/:id', protect, async (req, res) => {
    try {
        const booking = await Booking.findById(req.params.id);

        if (!booking) {
            return res.status(404).json({ success: false, message: 'Booking not found' });
        }

        let isAuthorized = req.user.userType === 'admin';
        if (!isAuthorized && req.user.userType === 'student') {
            const student = await Student.findOne({ userId: req.user._id });
            isAuthorized = !!student && booking.studentId.equals(student._id);
        }
        if (!isAuthorized && req.user.userType === 'landlord') {
            const landlord = await Landlord.findOne({ userId: req.user._id });
            isAuthorized = !!landlord && booking.landlordId.equals(landlord._id);
        }

        if (!isAuthorized) {
            return res.status(403).json({ success: false, message: 'Not authorized to cancel this booking' });
        }

        booking.status = 'cancelled';
        await booking.save();

        res.json({ success: true, message: 'Booking cancelled' });
    } catch (error) {
        console.error('Cancel booking error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

module.exports = router;
