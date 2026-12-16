import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRGetApplicationParams,
  BambooHRGetApplicationResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRId,
  bambooHRIdOrNull,
  bambooHRUrl,
  mapBambooHRApplication,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrGetApplicationTool: ToolConfig<
  BambooHRGetApplicationParams,
  BambooHRGetApplicationResponse
> = {
  id: 'bamboohr_get_application',
  name: 'BambooHR Get Application',
  description:
    'Get a BambooHR job application. Phone, address, desired salary, references, and answers are left out unless you include details.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    applicationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Application ID',
    },
    includeDetails: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Also return phone, address, links, education, available start date, desired salary, referrer, references, and question answers',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1/applicant_tracking/applications/${bambooHRId(params.applicationId, 'Application ID')}`
      ),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response, params) => {
    const application = toRecord(await response.json())
    const applicant = toRecord(application.applicant)
    return {
      success: true,
      output: {
        application: {
          ...mapBambooHRApplication(application),
          resumeFileId: bambooHRIdOrNull(application.resumeFileId),
          ...(params?.includeDetails === true
            ? {
                details: {
                  phoneNumber: applicant.phoneNumber ?? null,
                  address: applicant.address ?? null,
                  linkedinUrl: applicant.linkedinUrl ?? null,
                  websiteUrl: applicant.websiteUrl ?? null,
                  education: applicant.education ?? null,
                  availableStartDate: applicant.availableStartDate ?? null,
                  desiredSalary: application.desiredSalary ?? null,
                  referredBy: application.referredBy ?? null,
                  references: application.applicationReferences ?? null,
                  questionsAndAnswers: toArray(application.questionsAndAnswers)
                    .map(toRecord)
                    .map(({ question, answer }) => ({
                      question: toStringOrNull(toRecord(question).label),
                      answer: toStringOrNull(toRecord(answer).label),
                    })),
                },
              }
            : {}),
        },
      },
    }
  },

  outputs: {
    application: {
      type: 'object',
      description: 'The application',
      properties: {
        id: { type: 'string', description: 'Application ID', nullable: true },
        appliedDate: { type: 'string', description: 'When they applied', nullable: true },
        statusId: { type: 'string', description: 'Status ID', nullable: true },
        status: { type: 'string', description: 'Status', nullable: true },
        rating: { type: 'number', description: 'Rating', nullable: true },
        jobId: { type: 'string', description: 'Job ID', nullable: true },
        jobTitle: { type: 'string', description: 'Job title', nullable: true },
        applicantId: { type: 'string', description: 'Applicant ID', nullable: true },
        firstName: { type: 'string', description: 'First name', nullable: true },
        lastName: { type: 'string', description: 'Last name', nullable: true },
        email: { type: 'string', description: 'Email', nullable: true },
        source: { type: 'string', description: 'Where they applied from', nullable: true },
        resumeFileId: { type: 'string', description: 'Resume file ID', nullable: true },
        details: {
          type: 'json',
          description:
            'Only with details: phoneNumber, address, linkedinUrl, websiteUrl, education, availableStartDate, desiredSalary, referredBy, references, questionsAndAnswers',
          optional: true,
        },
      },
    },
  },
}
