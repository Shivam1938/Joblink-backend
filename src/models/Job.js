const mongoose = require('mongoose');

const jobSchema = new mongoose.Schema(
  {
    url: {
      type: String,
      required: [true, 'Job URL is required'],
      trim: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    company: {
      type: String,
      required: true,
      trim: true,
    },
    companyLogo: {
      type: String,
      default: '',
    },
    postedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    collectionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Collection',
      default: null,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    toJSON: {
      transform(_doc, ret) {
        delete ret.__v;
        return ret;
      },
    },
  }
);

jobSchema.index({ createdAt: -1 });
jobSchema.index({ company: 1 });
jobSchema.index({ collectionId: 1 });

module.exports = mongoose.model('Job', jobSchema);
