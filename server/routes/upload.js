const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { protect } = require('../middleware/auth');

const ALLOWED_UPLOAD_TYPES = {
    'image/jpeg': ['.jpg', '.jpeg'],
    'image/png': ['.png'],
    'image/gif': ['.gif'],
    'image/webp': ['.webp'],
    'application/pdf': ['.pdf']
};

// Configure storage
const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        const uploadDir = path.join(__dirname, '../uploads');
        // Create directory if it doesn't exist
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }
        cb(null, uploadDir);
    },
    filename: function (req, file, cb) {
        // Create unique filename: timestamp-random.ext
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname);
        cb(null, file.fieldname + '-' + uniqueSuffix + ext);
    }
});

const isAllowedMimeType = (mimetype) => Object.prototype.hasOwnProperty.call(ALLOWED_UPLOAD_TYPES, mimetype);
const hasAllowedExtension = (originalname, mimetype) => {
    const ext = path.extname(originalname).toLowerCase();
    const allowedExtensions = ALLOWED_UPLOAD_TYPES[mimetype] || [];
    return allowedExtensions.includes(ext);
};

const handleUploadError = (error, res) => {
    if (error instanceof multer.MulterError) {
        if (error.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ success: false, message: 'File must be 5MB or smaller' });
        }

        return res.status(400).json({ success: false, message: error.message || 'Upload failed' });
    }

    if (error) {
        return res.status(400).json({ success: false, message: error.message || 'Invalid upload' });
    }

    return null;
};

// File filter
const fileFilter = (req, file, cb) => {
    if (!isAllowedMimeType(file.mimetype) || !hasAllowedExtension(file.originalname, file.mimetype)) {
        return cb(new Error('Only JPG, PNG, GIF, WEBP, and PDF files are allowed'), false);
    }

    cb(null, true);
};

const upload = multer({
    storage: storage,
    fileFilter: fileFilter,
    limits: { fileSize: 5 * 1024 * 1024 } // 5MB limit
});

// Single file upload
router.post('/', protect, (req, res) => {
    upload.single('image')(req, res, (error) => {
        const handled = handleUploadError(error, res);
        if (handled) {
            return;
        }

        try {
            if (!req.file) {
                return res.status(400).json({ success: false, message: 'No file uploaded' });
            }

            const fileUrl = `/uploads/${req.file.filename}`;

            res.status(200).json({
                success: true,
                message: 'File uploaded successfully',
                data: {
                    url: fileUrl,
                    filename: req.file.filename,
                    originalname: req.file.originalname,
                    size: req.file.size
                }
            });
        } catch (uploadError) {
            console.error('Upload error:', uploadError);
            res.status(500).json({ success: false, message: 'Server error during upload' });
        }
    });
});

// Multiple files upload
router.post('/multiple', protect, (req, res) => {
    upload.array('images', 10)(req, res, (error) => {
        const handled = handleUploadError(error, res);
        if (handled) {
            return;
        }

        try {
            if (!req.files || req.files.length === 0) {
                return res.status(400).json({ success: false, message: 'No files uploaded' });
            }

            const files = req.files.map(file => ({
                url: `/uploads/${file.filename}`,
                filename: file.filename,
                originalname: file.originalname,
                size: file.size
            }));

            res.status(200).json({
                success: true,
                message: 'Files uploaded successfully',
                data: files
            });
        } catch (uploadError) {
            console.error('Upload error:', uploadError);
            res.status(500).json({ success: false, message: 'Server error during upload' });
        }
    });
});

module.exports = router;
