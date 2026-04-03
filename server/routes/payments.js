const express = require('express');
const router = express.Router();
const Payment = require('../models/Payment');
const Student = require('../models/Student');
const Landlord = require('../models/Landlord');
const { protect } = require('../middleware/auth');

// @route   GET /api/payments/me
// @desc    Get payments for current user
// @access  Private
router.get('/me', protect, async (req, res) => {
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
        } else if (req.user.userType !== 'admin') {
            return res.status(403).json({ success: false, message: 'Not authorized to view payments' });
        }

        const payments = await Payment.find(query)
            .populate('propertyId', 'title images rent deposit')
            .populate('bookingId', 'checkIn checkOut status')
            .sort('-createdAt');

        res.json({
            success: true,
            data: payments
        });
    } catch (error) {
        console.error('Get my payments error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

module.exports = router;
