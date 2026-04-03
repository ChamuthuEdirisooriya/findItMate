const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Student = require('../models/Student');
const Landlord = require('../models/Landlord');
const Notification = require('../models/Notification');
const { protect } = require('../middleware/auth');
const { uploaders } = require('../utils/uploader');

// @route   GET /api/users/me
// @desc    Get current user profile
// @access  Private
router.get('/me', protect, async (req, res) => {
    try {
        const user = await User.findById(req.user._id);

        let profile = null;
        if (user.userType === 'student') {
            profile = await Student.findOne({ userId: user._id }).populate('subscriptionId');
        } else if (user.userType === 'landlord') {
            profile = await Landlord.findOne({ userId: user._id }).populate('subscriptionId');
        }

        res.json({
            success: true,
            data: {
                user,
                profile
            }
        });
    } catch (error) {
        console.error('Get user error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// @route   PUT /api/users/me
// @desc    Update user profile
// @access  Private
router.put('/me', protect, async (req, res) => {
    try {
        const {
            name, phone, avatar,
            // Student fields
            university, studentId, course, yearOfStudy, budget, preferredRoomType, aboutMe,
            // Landlord fields
            businessName, businessAddress, numberOfProperties, yearsOfExperience, aboutProperties
        } = req.body;

        const user = await User.findByIdAndUpdate(
            req.user._id,
            { name, phone, avatar },
            { new: true }
        );

        let profile = null;

        // Update type-specific profile
        if (user.userType === 'student') {
            const studentUpdate = {};
            if (university !== undefined) studentUpdate.university = university;
            if (studentId !== undefined) studentUpdate.studentId = studentId;
            if (course !== undefined) studentUpdate.course = course;
            if (yearOfStudy !== undefined) studentUpdate.yearOfStudy = yearOfStudy;
            if (budget !== undefined) studentUpdate.budget = budget;
            if (preferredRoomType !== undefined) studentUpdate.preferredRoomType = preferredRoomType;
            if (aboutMe !== undefined) studentUpdate.aboutMe = aboutMe;

            if (Object.keys(studentUpdate).length > 0) {
                profile = await Student.findOneAndUpdate(
                    { userId: user._id },
                    studentUpdate,
                    { new: true }
                );
            } else {
                profile = await Student.findOne({ userId: user._id });
            }
        } else if (user.userType === 'landlord') {
            const landlordUpdate = {};
            if (businessName !== undefined) landlordUpdate.businessName = businessName;
            if (businessAddress !== undefined) landlordUpdate.businessAddress = businessAddress;
            if (numberOfProperties !== undefined) landlordUpdate.numberOfProperties = numberOfProperties;
            if (yearsOfExperience !== undefined) landlordUpdate.yearsOfExperience = yearsOfExperience;
            if (aboutProperties !== undefined) landlordUpdate.aboutProperties = aboutProperties;

            if (Object.keys(landlordUpdate).length > 0) {
                profile = await Landlord.findOneAndUpdate(
                    { userId: user._id },
                    landlordUpdate,
                    { new: true }
                );
            } else {
                profile = await Landlord.findOne({ userId: user._id });
            }
        }

        res.json({
            success: true,
            data: { user, profile }
        });
    } catch (error) {
        console.error('Update user error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// @route   PUT /api/users/me/password
// @desc    Change password
// @access  Private
router.put('/me/password', protect, async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body;

        const user = await User.findById(req.user._id);
        const isMatch = await user.comparePassword(currentPassword);

        if (!isMatch) {
            return res.status(400).json({ success: false, message: 'Current password is incorrect' });
        }

        user.password = newPassword;
        await user.save();

        // Create password change notification
        await Notification.create({
            userId: user._id,
            type: 'security',
            title: 'Password Changed',
            message: 'Your password was successfully changed. If this wasn\'t you, please contact support immediately.',
            actionUrl: '/settings'
        });

        res.json({ success: true, message: 'Password updated successfully' });
    } catch (error) {
        console.error('Password change error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

// @route   DELETE /api/users/me
// @desc    Delete user account and all data
// @access  Private
router.delete('/me', protect, async (req, res) => {
    try {
        const userId = req.user._id;
        const user = await User.findById(userId);
        const Booking = require('../models/Booking');
        const Favorite = require('../models/Favorite');
        const TourPlan = require('../models/TourPlan');
        const Property = require('../models/Property');
        const Message = require('../models/Message');
        const Conversation = require('../models/Conversation');
        const SecurityLog = require('../models/SecurityLog');
        const Subscription = require('../models/Subscription');
        const Payment = require('../models/Payment');
        const Lease = require('../models/Lease');
        const RentTracker = require('../models/RentTracker');
        const Review = require('../models/Review');
        const Issue = require('../models/Issue');
        const Verification = require('../models/Verification');
        const ChatbotConversation = require('../models/ChatbotConversation');
        const Admin = require('../models/Admin');

        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        const userConversationIds = await Conversation.find({ participants: userId }).distinct('_id');

        const recalculatePropertyRatings = async (propertyIds) => {
            const uniquePropertyIds = [...new Set(
                (propertyIds || [])
                    .filter(Boolean)
                    .map((id) => id.toString())
            )];

            await Promise.all(uniquePropertyIds.map(async (propertyId) => {
                const property = await Property.findById(propertyId);
                if (!property) {
                    return;
                }

                const reviews = await Review.find({ propertyId });
                if (reviews.length === 0) {
                    await Property.findByIdAndUpdate(propertyId, {
                        rating: 0,
                        reviewCount: 0
                    });
                    return;
                }

                const avgRating = reviews.reduce((acc, review) => acc + review.rating, 0) / reviews.length;
                await Property.findByIdAndUpdate(propertyId, {
                    rating: Math.round(avgRating * 10) / 10,
                    reviewCount: reviews.length
                });
            }));
        };

        // 1. Delete type-specific data
        if (user.userType === 'student') {
            const student = await Student.findOneAndDelete({ userId });

            if (student) {
                const [bookingIds, reviewPropertyIds] = await Promise.all([
                    Booking.find({ studentId: student._id }).distinct('_id'),
                    Review.find({ studentId: student._id }).distinct('propertyId')
                ]);

                await Promise.all([
                    Booking.deleteMany({ studentId: student._id }),
                    Favorite.deleteMany({
                        $or: [
                            { studentId: student._id },
                            { userId }
                        ]
                    }),
                    TourPlan.deleteMany({
                        $or: [
                            { userId },
                            { studentId: student._id }
                        ]
                    }),
                    Payment.deleteMany({
                        $or: [
                            { userId },
                            { studentId: student._id },
                            ...(bookingIds.length > 0 ? [{ bookingId: { $in: bookingIds } }] : [])
                        ]
                    }),
                    Lease.deleteMany({ studentId: student._id }),
                    RentTracker.deleteMany({ studentId: student._id }),
                    Review.deleteMany({ studentId: student._id })
                ]);

                await recalculatePropertyRatings(reviewPropertyIds);
            } else {
                await TourPlan.deleteMany({ userId });
            }
        } else if (user.userType === 'landlord') {
            const landlord = await Landlord.findOneAndDelete({ userId });

            if (landlord) {
                const [propertyIds, bookingIds] = await Promise.all([
                    Property.find({ landlordId: landlord._id }).distinct('_id'),
                    Booking.find({ landlordId: landlord._id }).distinct('_id')
                ]);

                await Promise.all([
                    Booking.deleteMany({
                        $or: [
                            { landlordId: landlord._id },
                            ...(propertyIds.length > 0 ? [{ propertyId: { $in: propertyIds } }] : [])
                        ]
                    }),
                    Payment.deleteMany({
                        $or: [
                            { userId },
                            { landlordId: landlord._id },
                            ...(bookingIds.length > 0 ? [{ bookingId: { $in: bookingIds } }] : []),
                            ...(propertyIds.length > 0 ? [{ propertyId: { $in: propertyIds } }] : [])
                        ]
                    }),
                    Lease.deleteMany({
                        $or: [
                            { landlordId: landlord._id },
                            ...(propertyIds.length > 0 ? [{ propertyId: { $in: propertyIds } }] : [])
                        ]
                    }),
                    RentTracker.deleteMany({
                        $or: [
                            { landlordId: landlord._id },
                            ...(propertyIds.length > 0 ? [{ propertyId: { $in: propertyIds } }] : [])
                        ]
                    }),
                    Review.deleteMany({
                        $or: [
                            { landlordId: landlord._id },
                            ...(propertyIds.length > 0 ? [{ propertyId: { $in: propertyIds } }] : [])
                        ]
                    }),
                    Issue.deleteMany({
                        $or: [
                            { reporterId: userId },
                            ...(propertyIds.length > 0 ? [{ propertyId: { $in: propertyIds } }] : [])
                        ]
                    }),
                    Favorite.deleteMany(
                        propertyIds.length > 0
                            ? { propertyId: { $in: propertyIds } }
                            : { propertyId: { $in: [] } }
                    ),
                    TourPlan.deleteMany({
                        $or: [
                            { userId },
                            { landlordId: landlord._id }
                        ]
                    }),
                    ...(propertyIds.length > 0
                        ? [
                            TourPlan.updateMany(
                                {
                                    $or: [
                                        { properties: { $in: propertyIds } },
                                        { optimizedOrder: { $in: propertyIds } }
                                    ]
                                },
                                {
                                    $pull: {
                                        properties: { $in: propertyIds },
                                        optimizedOrder: { $in: propertyIds }
                                    }
                                }
                            )
                        ]
                        : []),
                    ...(userConversationIds.length > 0
                        ? [
                            Message.deleteMany({ conversationId: { $in: userConversationIds } }),
                            Conversation.deleteMany({ _id: { $in: userConversationIds } })
                        ]
                        : []),
                    Property.deleteMany({ landlordId: landlord._id })
                ]);
            }
        } else if (user.userType === 'admin') {
            await Admin.findOneAndDelete({ userId });
        }

        // 2. Delete common data
        await Notification.deleteMany({ userId });

        await Message.deleteMany({ senderId: userId });
        await Conversation.updateMany(
            { _id: { $in: userConversationIds }, participants: userId },
            { $pull: { participants: userId } }
        );
        await Conversation.deleteMany({
            _id: { $in: userConversationIds },
            participants: { $size: 0 }
        });

        await Issue.deleteMany({ reporterId: userId });
        await Verification.deleteMany({ userId });
        await ChatbotConversation.deleteMany({ userId });

        await SecurityLog.deleteMany({ userId });

        await Subscription.findOneAndDelete({ userId });


        // 3. Delete User
        await user.deleteOne();

        res.json({ success: true, message: 'Account deleted successfully' });
    } catch (error) {
        console.error('Delete account error:', error);
        res.status(500).json({ success: false, message: 'Server error during account deletion' });
    }
});

// @route   POST /api/users/profile-pic
// @desc    Upload profile picture
// @access  Private
router.post('/profile-pic', protect, uploaders.avatars.single('avatar'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No image uploaded' });
        }

        // Update user avatar URL
        const user = await User.findByIdAndUpdate(
            req.user._id,
            { avatar: req.file.url },
            { new: true }
        );

        res.json({
            success: true,
            message: 'Profile picture updated successfully',
            data: {
                avatar: req.file.url,
                user
            }
        });
    } catch (error) {
        console.error('Profile pic upload error:', error);
        res.status(500).json({ success: false, message: 'Server error' });
    }
});

module.exports = router;
