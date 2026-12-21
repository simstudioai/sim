import type { OutputProperty } from '@/tools/types'

type OutputProperties = Record<string, OutputProperty>

const CONTACT_SEARCH_ATTRIBUTES = {
  firstName: { type: 'string', description: 'Contact first name', optional: true },
  middleName: { type: 'string', description: 'Contact middle name', optional: true },
  lastName: { type: 'string', description: 'Contact last name', optional: true },
  fullName: { type: 'string', description: 'Contact full name', optional: true },
  validDate: {
    type: 'string',
    description: 'Date on which the contact record was last validated',
    optional: true,
  },
  lastUpdatedDate: {
    type: 'string',
    description: 'Date on which the contact record was last updated',
    optional: true,
  },
  jobTitle: {
    type: 'string',
    description: 'Contact job title at current place of employment',
    optional: true,
  },
  contactAccuracyScore: {
    type: 'number',
    description:
      'This score indicates the likelihood that a contact is reachable and still employed by the company listed',
    optional: true,
  },
  managementLevel: {
    type: 'string',
    description: 'Comma-separated list of contact management levels',
    optional: true,
  },
  school: { type: 'string', description: 'Get last Education information', optional: true },
  hasEmail: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has an email address for the contact',
    optional: true,
  },
  hasSupplementalEmail: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has a supplemental email address for the contact',
    optional: true,
  },
  hasDirectPhone: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has a direct phone number for the contact',
    optional: true,
  },
  hasMobilePhone: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has a mobile phone number for the contact',
    optional: true,
  },
  hasCompanyIndustry: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has company industry for the contact',
    optional: true,
  },
  hasCompanyPhone: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has a company phone number for the contact',
    optional: true,
  },
  hasCompanyStreet: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has a street address for the contact',
    optional: true,
  },
  hasCompanyState: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has a state for the contact',
    optional: true,
  },
  hasCompanyZipCode: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has a zip code or postal code for the contact',
    optional: true,
  },
  hasCompanyCountry: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has a country for the contact',
    optional: true,
  },
  hasCompanyRevenue: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has company revenue data for the contact',
    optional: true,
  },
  hasCompanyEmployeeCount: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has company headcount data for the contact',
    optional: true,
  },
  directPhoneDoNotCall: {
    type: 'boolean',
    description: 'Contact flagged with do not call for direct phone',
    optional: true,
  },
  mobilePhoneDoNotCall: {
    type: 'boolean',
    description: 'Contact flagged with do not call for mobile phone',
    optional: true,
  },
  managementStatus: {
    type: 'object',
    description: 'Management status of the record',
    optional: true,
    properties: {
      underManagement: {
        type: 'boolean',
        description: 'Indicates whether record is under management within the contract period',
        optional: true,
      },
      purchaseDate: {
        type: 'string',
        description: 'Indicates when record was purchased if it is under management',
        optional: true,
      },
    },
  },
  company: {
    type: 'object',
    description: "Contact's company data for search request",
    optional: true,
    properties: {
      id: {
        type: 'number',
        description: 'Unique ZoomInfo identifier for a company',
        optional: true,
      },
      name: { type: 'string', description: 'Company Name', optional: true },
    },
  },
} satisfies OutputProperties

const CONTACT_ENRICH_ATTRIBUTES = {
  firstName: { type: 'string', description: 'Contact first name', optional: true },
  middleName: { type: 'string', description: 'Contact middle name', optional: true },
  lastName: { type: 'string', description: 'Contact last name', optional: true },
  email: {
    type: 'string',
    description: 'Work email address for the contact in example@example.com format',
    optional: true,
  },
  hasCanadianEmail: {
    type: 'boolean',
    description: "Indicates whether the contact's email address is associated with a Canada domain",
    optional: true,
  },
  supplementalEmail: {
    type: 'string',
    description: 'Supplemental email address for the contact in example@example.com format',
    optional: true,
  },
  phone: { type: 'string', description: 'Contact direct phone number', optional: true },
  directPhoneDoNotCall: {
    type: 'boolean',
    description: 'Contact flagged with do not call for direct phone',
    optional: true,
  },
  street: {
    type: 'string',
    description: "Street portion of the contact's work address",
    optional: true,
  },
  city: {
    type: 'string',
    description: "City portion of the contact's work address",
    optional: true,
  },
  region: {
    type: 'string',
    description: "State or province of the contact's work address",
    optional: true,
  },
  metroArea: {
    type: 'string',
    description: "Metro area of the contact's work address",
    optional: true,
  },
  zipCode: {
    type: 'string',
    description: "Zip code or postal code of the contact's work address",
    optional: true,
  },
  state: {
    type: 'string',
    description: "State or province of the contact's work address",
    optional: true,
  },
  country: { type: 'string', description: "Country of the contact's work address", optional: true },
  continent: {
    type: 'string',
    description: "Continent of the contact's work address",
    optional: true,
  },
  personHasMoved: {
    type: 'string',
    description:
      "Indicates ZoomInfo recognizes the contact does not match ZoomInfo's current company but does match known employment history",
    optional: true,
  },
  withinEu: {
    type: 'boolean',
    description: "Indicates whether the contact's work address is in Europe",
    optional: true,
  },
  withinCalifornia: {
    type: 'boolean',
    description: "Indicates whether the contact's work address is in California",
    optional: true,
  },
  withinCanada: {
    type: 'boolean',
    description: "Indicates whether the contact's work address is in Canada",
    optional: true,
  },
  validDate: {
    type: 'string',
    description: 'Date on which the contact record was last validated',
    optional: true,
  },
  lastUpdatedDate: {
    type: 'string',
    description: 'Date on which the contact record was last updated',
    optional: true,
  },
  noticeProvidedDate: {
    type: 'string',
    description: "Date on which the contact was notified of inclusion in ZoomInfo's database",
    optional: true,
  },
  salutation: { type: 'string', description: 'Contact salutation', optional: true },
  suffix: { type: 'string', description: 'Contact suffix', optional: true },
  jobTitle: {
    type: 'string',
    description: 'Contact job title at current place of employment',
    optional: true,
  },
  jobFunction: {
    type: 'object',
    description: 'Contact job function at current place of employment',
    optional: true,
    properties: {
      name: { type: 'string', description: 'Name of the job function', optional: true },
      department: {
        type: 'string',
        description: 'Department associated with the job function',
        optional: true,
      },
    },
  },
  education: {
    type: 'array',
    description: 'Contact education details',
    optional: true,
    items: {
      type: 'object',
      properties: {
        school: { type: 'string', description: 'School name', optional: true },
        educationDegree: {
          type: 'object',
          description: 'School type (e.g., High School, College, University)',
          optional: true,
          properties: {
            degree: {
              type: 'string',
              description:
                'Degree type (e.g., Bachelor of Science, Master of Arts, Doctor of Philosophy)',
              optional: true,
            },
            areaOfStudy: {
              type: 'string',
              description:
                'Area of study for the degree (e.g., Computer Science, Business Administration, Economics)',
              optional: true,
            },
          },
        },
      },
    },
  },
  hashedEmails: {
    type: 'array',
    description: 'Contact MD5 encrypted email address(es)',
    optional: true,
    items: { type: 'string' },
  },
  picture: {
    type: 'string',
    description: 'The URL which can be used to retrieve a photo for the contact',
    optional: true,
  },
  techSkills: {
    type: 'array',
    description: 'List of technology skills identified for a contact',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Unique identifier for the technology skill',
          optional: true,
        },
        name: { type: 'string', description: 'Name of the technology skill', optional: true },
      },
    },
  },
  mobilePhone: { type: 'string', description: 'Contact mobile phone', optional: true },
  mobilePhoneDoNotCall: {
    type: 'boolean',
    description: 'Contact flagged with do not call for mobile phone',
    optional: true,
  },
  directPhoneAlt: {
    type: 'array',
    description:
      'Alternative direct phone numbers with their sources, providing multiple direct phone options from different data sources',
    optional: true,
    items: {
      type: 'object',
      properties: {
        value: {
          type: 'string',
          description: 'The phone number or email address value',
          optional: true,
        },
        source: {
          type: 'string',
          description: 'The source identifier indicating which data source provided this value',
          optional: true,
        },
      },
    },
  },
  mobilePhoneAlt: {
    type: 'array',
    description:
      'Alternative mobile phone numbers with their sources, providing multiple mobile phone options from different data sources',
    optional: true,
    items: {
      type: 'object',
      properties: {
        value: {
          type: 'string',
          description: 'The phone number or email address value',
          optional: true,
        },
        source: {
          type: 'string',
          description: 'The source identifier indicating which data source provided this value',
          optional: true,
        },
      },
    },
  },
  emailAlt: {
    type: 'array',
    description:
      'Alternative email addresses with their sources, providing multiple email options from different data sources',
    optional: true,
    items: {
      type: 'object',
      properties: {
        value: {
          type: 'string',
          description: 'The phone number or email address value',
          optional: true,
        },
        source: {
          type: 'string',
          description: 'The source identifier indicating which data source provided this value',
          optional: true,
        },
      },
    },
  },
  externalUrls: {
    type: 'array',
    description: 'Social media URLs for the contact (e.g., Facebook, Twitter, LinkedIn)',
    optional: true,
    items: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          description: 'Type of social media account (e.g., Facebook, Twitter, LinkedIn)',
          optional: true,
        },
        url: { type: 'string', description: 'URL for the social media account', optional: true },
      },
    },
  },
  contactAccuracyScore: {
    type: 'string',
    description:
      'This score indicates the likelihood that a contact is reachable and still employed by the company listed',
    optional: true,
  },
  isDefunct: {
    type: 'boolean',
    description: 'Indicates whether the company associated with the contact still exists',
    optional: true,
  },
  employmentHistory: {
    type: 'array',
    description: 'Contact employment history',
    optional: true,
    items: {
      type: 'object',
      properties: {
        jobTitle: {
          type: 'string',
          description: 'Contact title at current place of employment',
          optional: true,
        },
        managementLevel: {
          type: 'array',
          description: 'Contact management level',
          optional: true,
          items: { type: 'string' },
        },
        fromDate: { type: 'string', description: 'Start date for this employment', optional: true },
        toDate: { type: 'string', description: 'End date for this employment', optional: true },
        company: {
          type: 'object',
          description: 'Company for employment',
          optional: true,
          properties: {
            companyId: {
              type: 'number',
              description: 'Unique ZoomInfo identifier for a company',
              optional: true,
            },
            companyName: { type: 'string', description: 'Company name', optional: true },
            companyPhone: { type: 'string', description: 'Company phone', optional: true },
            companyWebsite: {
              type: 'string',
              description: 'Company website URL in http://www.example.com format',
              optional: true,
            },
          },
        },
      },
    },
  },
  managementLevel: {
    type: 'array',
    description: 'List of contact management levels',
    optional: true,
    items: { type: 'string' },
  },
  locationCompanyId: {
    type: 'number',
    description: "Company Id of contact's company",
    optional: true,
  },
  positionStartDate: {
    type: 'string',
    description: 'The date on which the contact began their current employment',
    optional: true,
  },
  yearsOfExperience: { type: 'string', description: 'Years of overall experience', optional: true },
  engagements: {
    type: 'array',
    description: "List of the contact's engagements",
    optional: true,
    items: {
      type: 'object',
      properties: {
        engagementDate: { type: 'string', description: 'Date of engagement', optional: true },
        engagementType: { type: 'string', description: 'Type of engagement', optional: true },
      },
    },
  },
  company: {
    type: 'object',
    description: "Contact's company data",
    optional: true,
    properties: {
      socialMediaUrls: {
        type: 'array',
        description:
          'Social media URLs for the company (e.g., Facebook, Twitter, LinkedIn and so on)',
        optional: true,
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', description: 'Type of social media account', optional: true },
            url: {
              type: 'string',
              description: 'URL for the social media account',
              optional: true,
            },
            followerCount: {
              type: 'string',
              description: 'Number of followers for the social media account',
              optional: true,
            },
          },
        },
      },
      primaryIndustry: {
        type: 'array',
        description: 'Top-level industry for a company',
        optional: true,
        items: { type: 'string' },
      },
      primaryIndustryCode: {
        type: 'array',
        description: 'Top-level industry for a company along with its code',
        optional: true,
        items: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'Unique identifier for the industry code',
              optional: true,
            },
            name: { type: 'string', description: 'Name of the industry code', optional: true },
          },
        },
      },
      primarySubIndustryCode: {
        type: 'array',
        description: 'Top-level sub-industry for a company along with its code',
        optional: true,
        items: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'Unique identifier for the sub-industry code',
              optional: true,
            },
            name: { type: 'string', description: 'Name of the sub-industry code', optional: true },
          },
        },
      },
      industries: {
        type: 'array',
        description: 'The industry grouping for the company',
        optional: true,
        items: { type: 'string' },
      },
      industryCodes: {
        type: 'array',
        description: 'The industry grouping for the company along with its codes',
        optional: true,
        items: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'Unique identifier for the industry code',
              optional: true,
            },
            name: { type: 'string', description: 'Name of the industry code', optional: true },
          },
        },
      },
      website: { type: 'string', description: 'Company website', optional: true },
      type: {
        type: 'string',
        description: 'Company type (private, public, npo, education, government, other)',
        optional: true,
      },
      ticker: {
        type: 'string',
        description: 'Company public stock exchange ticker',
        optional: true,
      },
      name: { type: 'string', description: 'Company name', optional: true },
      description: {
        type: 'string',
        description: 'Description associated with the company',
        optional: true,
      },
      phone: { type: 'string', description: 'Company phone number', optional: true },
      fax: {
        type: 'string',
        description: 'Fax number of the company headquarters',
        optional: true,
      },
      street: {
        type: 'string',
        description: "Street portion of the company's primary address",
        optional: true,
      },
      city: {
        type: 'string',
        description: "City of the company's primary address",
        optional: true,
      },
      state: {
        type: 'string',
        description: "State or province of the company's primary address",
        optional: true,
      },
      zipCode: {
        type: 'string',
        description: "Zip code or postal code of the company's primary address",
        optional: true,
      },
      country: {
        type: 'string',
        description: "Country of the company's primary address",
        optional: true,
      },
      continent: {
        type: 'string',
        description: "Continent of the company's primary address",
        optional: true,
      },
      logo: {
        type: 'string',
        description: 'The URL which can be used to retrieve the logo for the company',
        optional: true,
      },
      alternateLogos: {
        type: 'array',
        description: 'List of alternate logos for the company',
        optional: true,
        items: { type: 'string' },
      },
      employeeCount: {
        type: 'number',
        description: 'Employee count of the company',
        optional: true,
      },
      sicCodes: {
        type: 'array',
        description:
          'The Standard Industrial Classification is a system for classifying industries by a four-digit numerical code assigned by the U.S',
        optional: true,
        items: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'Unique identifier for the SIC code',
              optional: true,
            },
            name: { type: 'string', description: 'Name of the SIC code', optional: true },
          },
        },
      },
      naicsCodes: {
        type: 'array',
        description: 'Four-digit numerical codes assigned by the U.S',
        optional: true,
        items: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'Unique identifier for the NAICS code',
              optional: true,
            },
            name: { type: 'string', description: 'Name of the NAICS code', optional: true },
          },
        },
      },
      employeeRange: {
        type: 'string',
        description: 'Employee range at the company',
        optional: true,
      },
      employeeGrowth: {
        type: 'object',
        description: 'Employee growth rate at the company',
        optional: true,
        properties: {
          oneYearGrowthRate: {
            type: 'string',
            description: 'One-year growth rate',
            optional: true,
          },
          twoYearGrowthRate: {
            type: 'string',
            description: 'Two-year growth rate',
            optional: true,
          },
          employeeGrowthDataPoints: {
            type: 'array',
            description: 'Quarter-by-quarter breakdown of total employee count',
            optional: true,
            items: {
              type: 'object',
              properties: {
                label: {
                  type: 'string',
                  description: "Label for the data point (e.g., '21 - Q1')",
                  optional: true,
                },
                employeeCount: {
                  type: 'number',
                  description: 'Total employee count for the data point',
                  optional: true,
                },
              },
            },
          },
        },
      },
      revenueRange: { type: 'string', description: 'Revenue range for a company', optional: true },
      id: { type: 'number', description: 'Unique ZoomInfo ID', optional: true },
      revenue: {
        type: 'string',
        description: 'Company revenue (e.g., 400 Million)',
        optional: true,
      },
      revenueNumeric: {
        type: 'number',
        description: 'Company revenue expressed numerically (e.g',
        optional: true,
      },
      ranking: {
        type: 'array',
        description: 'Company ranking list (e.g., Fortune 500 and so on)',
        optional: true,
        items: { type: 'string' },
      },
      division: {
        type: 'string',
        description: 'Contact primary division name at current place of employment',
        optional: true,
      },
    },
  },
} satisfies OutputProperties
const CONTACT_ENRICH_META = {
  matchStatus: {
    type: 'string',
    description:
      'The match status for the contact enrich operation, indicating whether a match was found and the type of match',
  },
  input: {
    type: 'object',
    description: 'The input criteria that was used to perform the contact enrich match',
    properties: {
      personId: {
        type: 'number',
        description: 'The unique ZoomInfo identifier for the contact',
        optional: true,
      },
      fullName: { type: 'string', description: 'The full name of the contact', optional: true },
      firstName: { type: 'string', description: 'The first name of the contact', optional: true },
      lastName: { type: 'string', description: 'The last name of the contact', optional: true },
      emailAddress: {
        type: 'string',
        description: 'The primary email address for the contact (format: example@example.com)',
        optional: true,
      },
      phone: {
        type: 'string',
        description: 'The direct dial or mobile phone number for the contact',
        optional: true,
      },
      jobTitle: {
        type: 'string',
        description:
          'The professional job title of the contact at their current place of employment',
        optional: true,
      },
      hashedEmail: {
        type: 'string',
        description:
          "A cryptographically hashed version of the contact's email address (supporting MD5, SHA1, SHA256, and SHA512) for secure matching without exposing",
        optional: true,
      },
      externalURL: {
        type: 'string',
        description:
          'Associated social media and professional network profile URLs for the contact (e.g., LinkedIn, Twitter, Facebook)',
        optional: true,
      },
      lastUpdatedDateAfter: {
        type: 'string',
        description:
          "The date after which the contact's profile was last updated (uses YYYY-MM-DD format)",
        optional: true,
      },
      validDateAfter: {
        type: 'string',
        description:
          "The date after which the contact's profile was last validated (uses YYYY-MM-DD format)",
        optional: true,
      },
      contactAccuracyScoreMin: {
        type: 'string',
        description: 'Minimum accuracy score for enrich result',
        optional: true,
      },
      companyId: {
        type: 'number',
        description: 'Unique ZoomInfo identifier for a company',
        optional: true,
      },
      companyName: { type: 'string', description: 'Company name', optional: true },
    },
  },
  warnings: {
    type: 'array',
    description:
      'Details about any warnings encountered during the validation of the enrich request input criteria',
    optional: true,
    items: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Warning code', optional: true },
        message: { type: 'string', description: 'Warning message', optional: true },
        fields: {
          type: 'array',
          description: 'Fields associated with the warning',
          optional: true,
          items: { type: 'string' },
        },
      },
    },
  },
} satisfies OutputProperties

const COMPANY_SEARCH_ATTRIBUTES = {
  name: { type: 'string', description: 'Company Name', optional: true },
  city: { type: 'string', description: "City of the company's primary address", optional: true },
  state: {
    type: 'string',
    description: "State or province of the company's primary address",
    optional: true,
  },
  country: {
    type: 'string',
    description: "Country of the company's primary address",
    optional: true,
  },
  revenue: {
    type: 'string',
    description: "Approximate yearly revenue for the company in 1000's",
    optional: true,
  },
  employeeCount: {
    type: 'string',
    description: 'Approximate number of people employed by the company',
    optional: true,
  },
  website: { type: 'string', description: 'Company website URL', optional: true },
  logo: {
    type: 'string',
    description: 'The URL which can be used to retrieve the logo for the company',
    optional: true,
  },
  managementStatus: {
    type: 'object',
    description: 'Management status of the record',
    optional: true,
    properties: {
      underManagement: {
        type: 'boolean',
        description: 'Indicates whether record is under management within the contract period',
        optional: true,
      },
      purchaseDate: {
        type: 'string',
        description: 'Indicates when record was purchased if it is under management',
        optional: true,
      },
    },
  },
} satisfies OutputProperties

const COMPANY_ENRICH_ATTRIBUTES = {
  socialMediaUrls: {
    type: 'array',
    description: 'Social media URLs for the company (e.g., Facebook, Twitter, LinkedIn and so on)',
    optional: true,
    items: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Type of social media account', optional: true },
        url: { type: 'string', description: 'URL for the social media account', optional: true },
        followerCount: {
          type: 'string',
          description: 'Number of followers for the social media account',
          optional: true,
        },
      },
    },
  },
  primaryIndustry: {
    type: 'array',
    description: 'Top-level industry for a company',
    optional: true,
    items: { type: 'string' },
  },
  primaryIndustryCode: {
    type: 'array',
    description: 'Top-level industry for a company along with its code',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Unique identifier for the industry code',
          optional: true,
        },
        name: { type: 'string', description: 'Name of the industry code', optional: true },
      },
    },
  },
  primarySubIndustryCode: {
    type: 'array',
    description: 'Top-level sub-industry for a company along with its code',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Unique identifier for the sub-industry code',
          optional: true,
        },
        name: { type: 'string', description: 'Name of the sub-industry code', optional: true },
      },
    },
  },
  industries: {
    type: 'array',
    description: 'The industry grouping for the company',
    optional: true,
    items: { type: 'string' },
  },
  industryCodes: {
    type: 'array',
    description: 'The industry grouping for the company along with its codes',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Unique identifier for the industry code',
          optional: true,
        },
        name: { type: 'string', description: 'Name of the industry code', optional: true },
      },
    },
  },
  website: { type: 'string', description: 'Company website', optional: true },
  type: {
    type: 'string',
    description: 'Company type (private, public, npo, education, government, other)',
    optional: true,
  },
  ticker: { type: 'string', description: 'Company public stock exchange ticker', optional: true },
  name: { type: 'string', description: 'Company name', optional: true },
  description: {
    type: 'string',
    description: 'Description associated with the company',
    optional: true,
  },
  phone: { type: 'string', description: 'Company phone number', optional: true },
  fax: { type: 'string', description: 'Fax number of the company headquarters', optional: true },
  street: {
    type: 'string',
    description: "Street portion of the company's primary address",
    optional: true,
  },
  city: { type: 'string', description: "City of the company's primary address", optional: true },
  state: {
    type: 'string',
    description: "State or province of the company's primary address",
    optional: true,
  },
  zipCode: {
    type: 'string',
    description: "Zip code or postal code of the company's primary address",
    optional: true,
  },
  country: {
    type: 'string',
    description: "Country of the company's primary address",
    optional: true,
  },
  continent: {
    type: 'string',
    description: "Continent of the company's primary address",
    optional: true,
  },
  logo: {
    type: 'string',
    description: 'The URL which can be used to retrieve the logo for the company',
    optional: true,
  },
  alternateLogos: {
    type: 'array',
    description: 'List of alternate logos for the company',
    optional: true,
    items: { type: 'string' },
  },
  employeeCount: { type: 'number', description: 'Employee count of the company', optional: true },
  sicCodes: {
    type: 'array',
    description:
      'The Standard Industrial Classification is a system for classifying industries by a four-digit numerical code assigned by the U.S',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Unique identifier for the SIC code', optional: true },
        name: { type: 'string', description: 'Name of the SIC code', optional: true },
      },
    },
  },
  naicsCodes: {
    type: 'array',
    description: 'Four-digit numerical codes assigned by the U.S',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Unique identifier for the NAICS code', optional: true },
        name: { type: 'string', description: 'Name of the NAICS code', optional: true },
      },
    },
  },
  employeeRange: { type: 'string', description: 'Employee range at the company', optional: true },
  employeeGrowth: {
    type: 'object',
    description: 'Employee growth rate at the company',
    optional: true,
    properties: {
      oneYearGrowthRate: { type: 'string', description: 'One-year growth rate', optional: true },
      twoYearGrowthRate: { type: 'string', description: 'Two-year growth rate', optional: true },
      employeeGrowthDataPoints: {
        type: 'array',
        description: 'Quarter-by-quarter breakdown of total employee count',
        optional: true,
        items: {
          type: 'object',
          properties: {
            label: {
              type: 'string',
              description: "Label for the data point (e.g., '21 - Q1')",
              optional: true,
            },
            employeeCount: {
              type: 'number',
              description: 'Total employee count for the data point',
              optional: true,
            },
          },
        },
      },
    },
  },
  revenueRange: { type: 'string', description: 'Revenue range for a company', optional: true },
  domainList: {
    type: 'array',
    description: 'List of domains associated with a company',
    optional: true,
    items: { type: 'string' },
  },
  revenue: {
    type: 'number',
    description: "Approximate yearly revenue for the company in 1000's",
    optional: true,
  },
  numberOfContactsInZoomInfo: {
    type: 'number',
    description: 'Number of ZoomInfo contacts associated with company',
    optional: true,
  },
  companyStatus: { type: 'string', description: 'Company status', optional: true },
  companyStatusDate: {
    type: 'string',
    description: 'Date of last company status update',
    optional: true,
  },
  competitors: {
    type: 'array',
    description: 'List of competitors',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'number',
          description: 'Unique ZoomInfo identifier for the competitor',
          optional: true,
        },
        name: { type: 'string', description: 'Name of the competitor', optional: true },
        rank: { type: 'number', description: 'Ranking of the competitor', optional: true },
        website: { type: 'string', description: 'Website of the competitor', optional: true },
        employeeCount: {
          type: 'number',
          description: 'EmployeeCount of the competitor',
          optional: true,
        },
      },
    },
  },
  ultimateParentId: {
    type: 'number',
    description: 'Unique ZoomInfo identifier for ultimate parent company (if exists)',
    optional: true,
  },
  ultimateParentName: {
    type: 'string',
    description: 'Company name for ultimate parent company (if exists)',
    optional: true,
  },
  ultimateParentRevenue: {
    type: 'number',
    description: 'Approximate yearly revenue for the ultimate parent company',
    optional: true,
  },
  ultimateParentEmployees: {
    type: 'number',
    description: 'Approximate number of people employed by the ultimate parent company',
    optional: true,
  },
  subUnitType: {
    type: 'string',
    description: 'Company sub unit types (e.g., division, subsidiary, etc.)',
    optional: true,
  },
  subUnitIndustries: {
    type: 'array',
    description: 'Company sub unit industries',
    optional: true,
    items: { type: 'string' },
  },
  parentId: {
    type: 'number',
    description: 'Unique ZoomInfo identifier associated with the parent company',
    optional: true,
  },
  parentName: {
    type: 'string',
    description: 'Company name associated with the parent company',
    optional: true,
  },
  locationCount: {
    type: 'number',
    description: 'Number of office locations associated with a company',
    optional: true,
  },
  locationMatch: {
    type: 'object',
    description: 'Location details that match address-related input parameters',
    optional: true,
    properties: {
      companyId: {
        type: 'number',
        description: 'Unique ZoomInfo identifier for the company',
        optional: true,
      },
      address: {
        type: 'object',
        description: "Address details for the company's location",
        optional: true,
        properties: {
          street: {
            type: 'string',
            description: "Street portion of the company's location",
            optional: true,
          },
          city: {
            type: 'string',
            description: "City of the company's primary address",
            optional: true,
          },
          state: {
            type: 'string',
            description: "State or province of the company's address",
            optional: true,
          },
          country: {
            type: 'string',
            description: "Country of the company's primary address",
            optional: true,
          },
          zipCode: {
            type: 'string',
            description: "Zip code or postal code of the company's address",
            optional: true,
          },
        },
      },
      addressStatus: {
        type: 'string',
        description: 'Address status for the location (CURRENT, VALID, PAST)',
        optional: true,
      },
    },
  },
  metroArea: { type: 'string', description: 'Company metro area', optional: true },
  lastUpdatedDate: {
    type: 'string',
    description: 'Date on which the company record was last updated',
    optional: true,
  },
  createdDate: {
    type: 'string',
    description: 'Date on which the company record was created',
    optional: true,
  },
  certificationDate: { type: 'string', description: 'Date of certification', optional: true },
  certified: {
    type: 'boolean',
    description:
      "Denotes if ZoomInfo's research and data team has confirmed activity within the past 12 months",
    optional: true,
  },
  products: {
    type: 'array',
    description: 'List of products associated with a company',
    optional: true,
    items: { type: 'string' },
  },
  companyFunding: {
    type: 'array',
    description: 'List of funding rounds including date, type , investors, and amount',
    optional: true,
    items: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Date of funding round', optional: true },
        type: { type: 'string', description: 'Type of funding round', optional: true },
        amount: { type: 'number', description: 'Amount of funding round', optional: true },
        investors: {
          type: 'array',
          description: 'Investors in funding round',
          optional: true,
          items: { type: 'string' },
        },
      },
    },
  },
  recentFundingAmount: {
    type: 'number',
    description: 'Most recent funding amount',
    optional: true,
  },
  recentFundingDate: { type: 'string', description: 'Date of most recent funding', optional: true },
  totalFundingAmount: { type: 'number', description: 'Total funding to date', optional: true },
  foundedYear: { type: 'string', description: 'Year the company was founded', optional: true },
  businessModel: {
    type: 'array',
    description: 'Business model for a company',
    optional: true,
    items: { type: 'string' },
  },
  isDefunct: {
    type: 'boolean',
    description: 'Indicates whether the company still exists',
    optional: true,
  },
  departmentBudgets: {
    type: 'object',
    description: 'Estimated department budgets',
    optional: true,
    properties: {
      marketingBudget: { type: 'number', description: 'Marketing budget', optional: true },
      financialBudget: { type: 'number', description: 'Finance budget', optional: true },
      itBudget: { type: 'number', description: 'IT budget', optional: true },
      hrBudget: { type: 'number', description: 'HR budget', optional: true },
    },
  },
  employeeCountByDepartment: {
    type: 'object',
    description: 'Employee count by company department',
    optional: true,
    properties: {
      cSuite: { type: 'number', description: 'CSuite', optional: true },
      finance: { type: 'number', description: 'Finance', optional: true },
      humanResources: { type: 'number', description: 'HumanResources', optional: true },
      sales: { type: 'number', description: 'Sales', optional: true },
      operations: { type: 'number', description: 'Operations', optional: true },
      informationTechnology: {
        type: 'number',
        description: 'InformationTechnology',
        optional: true,
      },
      engineeringAndTechnical: {
        type: 'number',
        description: 'EngineeringAndTechnical',
        optional: true,
      },
      marketing: { type: 'number', description: 'Marketing', optional: true },
      legal: { type: 'number', description: 'Legal', optional: true },
      medicalAndHealth: { type: 'number', description: 'MedicalAndHealth', optional: true },
    },
  },
  engagements: {
    type: 'array',
    description: "List of the company's engagements",
    optional: true,
    items: {
      type: 'object',
      properties: {
        engagementDate: { type: 'string', description: 'Date of engagement', optional: true },
        engagementType: { type: 'string', description: 'Type of engagement', optional: true },
      },
    },
  },
} satisfies OutputProperties
const COMPANY_ENRICH_META = {
  matchStatus: {
    type: 'string',
    description:
      'The match status for the company enrich operation, indicating whether a match was found and the type of match',
  },
  input: {
    type: 'object',
    description: 'The input criteria that was used to perform the company enrich match',
    properties: {
      companyId: {
        type: 'number',
        description: 'The unique ZoomInfo identifier for the associated company',
        optional: true,
      },
      companyName: {
        type: 'string',
        description: 'The name of the associated company',
        optional: true,
      },
      companyWebsite: {
        type: 'string',
        description: 'Company website URL in http://www.example.com format',
        optional: true,
      },
      companyTicker: { type: 'string', description: 'Company stock ticker symbol', optional: true },
      companyPhone: {
        type: 'string',
        description: 'Phone number of the company headquarters',
        optional: true,
      },
      companyFax: {
        type: 'string',
        description: 'Fax number of the company headquarters',
        optional: true,
      },
      companyStreet: {
        type: 'string',
        description: "Street portion of the company's primary address",
        optional: true,
      },
      companyCity: {
        type: 'string',
        description: "City portion of the company's primary address",
        optional: true,
      },
      companyState: {
        type: 'string',
        description: 'Company state (U.S.) or province (Canada)',
        optional: true,
      },
      companyZipCode: {
        type: 'string',
        description: "Zip code or postal code of the company's primary address",
        optional: true,
      },
      companyCountry: {
        type: 'string',
        description: "Country of the company's primary address",
        optional: true,
      },
      ipAddress: {
        type: 'string',
        description: 'IP address associated with the company',
        optional: true,
      },
    },
  },
  warnings: {
    type: 'array',
    description:
      'Details about any warnings encountered during the validation of the enrich request input criteria',
    optional: true,
    items: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Warning code', optional: true },
        message: { type: 'string', description: 'Warning message', optional: true },
        fields: {
          type: 'array',
          description: 'Fields associated with the warning',
          optional: true,
          items: { type: 'string' },
        },
      },
    },
  },
} satisfies OutputProperties

const CORPORATE_HIERARCHY_ATTRIBUTES = {
  companyId: {
    type: 'number',
    description: 'Unique ZoomInfo identifier for a company',
    optional: true,
  },
  parentage: {
    type: 'array',
    description: 'Lists companies higher up in the corporate hierarchy for this company',
    optional: true,
    items: {
      type: 'object',
      properties: {
        city: {
          type: 'string',
          description: "City of the company's primary address",
          optional: true,
        },
        state: {
          type: 'string',
          description: "State or province of the company's primary address",
          optional: true,
        },
        companyId: {
          type: 'string',
          description: 'Unique ZoomInfo identifier for a company',
          optional: true,
        },
        companyName: { type: 'string', description: 'Company name', optional: true },
        subUnitType: {
          type: 'string',
          description: 'Company sub types (e.g., division, subsidiary)',
          optional: true,
        },
        subUnitDesc: {
          type: 'string',
          description: 'Contains a description of the sub unit listed in the corporate hierarchy',
          optional: true,
        },
        acquiredByDate: {
          type: 'string',
          description:
            'Denotes the date when the parent company acquired the input company if available',
          optional: true,
        },
      },
    },
  },
  familyTree: {
    type: 'array',
    description: 'Lists companies and locations in the family tree for this company',
    optional: true,
    items: {
      type: 'object',
      properties: {
        city: {
          type: 'string',
          description: "City of the company's primary address",
          optional: true,
        },
        state: {
          type: 'string',
          description: "State or province of the company's primary address",
          optional: true,
        },
        companyId: {
          type: 'number',
          description: 'Unique ZoomInfo identifier for a company',
          optional: true,
        },
        name: { type: 'string', description: 'Company name', optional: true },
        familyNodes: {
          type: 'array',
          description:
            'Denotes a branch or sub-branch of the family tree within the corporate hierarchy',
          optional: true,
          items: {
            type: 'object',
            properties: {
              city: {
                type: 'string',
                description: "City of the company's primary address",
                optional: true,
              },
              state: {
                type: 'string',
                description: "State or province of the company's primary address",
                optional: true,
              },
              name: { type: 'string', description: 'Company name', optional: true },
              companyId: {
                type: 'number',
                description: 'Unique ZoomInfo identifier for a company',
                optional: true,
              },
              subUnitTypeInfo: {
                type: 'object',
                description:
                  'Denotes the type of sub-unit represented by a family node within the corporate hierarchy',
                properties: {
                  typeId: {
                    type: 'number',
                    description: 'ID of the sub unit type',
                    optional: true,
                  },
                  typeDescription: {
                    type: 'string',
                    description: 'Description of the sub unit type',
                  },
                },
              },
              familyNodes: {
                type: 'array',
                description:
                  'Denotes a branch or sub-branch of the family tree within the corporate hierarchy',
                optional: true,
                items: { type: 'json' },
              },
            },
          },
        },
      },
    },
  },
} satisfies OutputProperties
const CORPORATE_HIERARCHY_META = {
  matchStatus: {
    type: 'string',
    description:
      'The match status for the corporate hierarchy enrich operation, indicating whether a match was found and the type of match',
  },
  input: {
    type: 'object',
    description: 'The input criteria that was used to perform the corporate hierarchy enrich match',
    properties: {
      companyId: {
        type: 'number',
        description: 'Unique ZoomInfo identifier for a company',
        optional: true,
      },
      companyName: { type: 'string', description: 'Company name', optional: true },
      companyWebsite: {
        type: 'string',
        description: 'Company website URL in http://www.example.com format',
        optional: true,
      },
    },
  },
  warnings: {
    type: 'array',
    description:
      'Details about any warnings encountered during the validation of the enrich request input criteria',
    optional: true,
    items: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Warning code', optional: true },
        message: { type: 'string', description: 'Warning message', optional: true },
        fields: {
          type: 'array',
          description: 'Fields associated with the warning',
          optional: true,
          items: { type: 'string' },
        },
      },
    },
  },
} satisfies OutputProperties

const INTENT_ATTRIBUTES = {
  category: { type: 'string', description: 'Intent category', optional: true },
  topic: { type: 'string', description: 'Intent topic', optional: true },
  signalScore: { type: 'number', description: 'Signal score for the topic', optional: true },
  audienceStrength: {
    type: 'string',
    description: 'Audience strength for the topic',
    optional: true,
  },
  signalDate: { type: 'string', description: 'Date the signal was identified', optional: true },
  company: {
    type: 'object',
    description: 'Company data for the intent topic',
    optional: true,
    properties: {
      id: {
        type: 'string',
        description: 'ZoomInfo unique identifier for the company',
        optional: true,
      },
      name: { type: 'string', description: 'Company name', optional: true },
      website: { type: 'string', description: 'Company domain', optional: true },
      hasOtherTopicConsumption: {
        type: 'boolean',
        description: 'Indicates whether a company has other topics with increased consumption',
        optional: true,
      },
    },
  },
  recommendedContacts: {
    type: 'array',
    description: 'Suggested contacts at the company that are related to the intent topic',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Unique ZoomInfo identifier for the contact' },
        firstName: { type: 'string', description: 'Contact first name', optional: true },
        lastName: { type: 'string', description: 'Contact last name', optional: true },
        jobTitle: {
          type: 'string',
          description: 'Contact job title at current place of employment',
          optional: true,
        },
        companyName: { type: 'string', description: 'Company name of the contact', optional: true },
        jobFunctions: {
          type: 'array',
          description:
            "Contact's job functions. This is an array of job functions that the contact holds or has held",
          optional: true,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Name of the job function', optional: true },
              department: {
                type: 'string',
                description: 'Department associated with the job function',
                optional: true,
              },
            },
          },
        },
      },
    },
  },
  spikesInDateRange: {
    type: 'number',
    description: 'The total number of intent signals detected during your specified timeframe',
    optional: true,
  },
  topSignalLocations: {
    type: 'array',
    description: 'Up to top 3 signal locations identified for the Intent',
    optional: true,
    items: {
      type: 'object',
      properties: {
        city: {
          type: 'string',
          description: "City for the intent's signal location",
          optional: true,
        },
        country: {
          type: 'string',
          description: "Country for the intent's signal location",
          optional: true,
        },
        state: {
          type: 'string',
          description: "State for the intent's signal location",
          optional: true,
        },
      },
    },
  },
} satisfies OutputProperties

const NEWS_ATTRIBUTES = {
  domain: { type: 'string', description: 'Domain name of the news source', optional: true },
  title: { type: 'string', description: 'Title of the news article', optional: true },
  url: { type: 'string', description: 'Full URL of the article', optional: true },
  imageUrl: { type: 'string', description: 'URL of the article image', optional: true },
  pageDate: { type: 'string', description: 'Publish date of the article', optional: true },
  categories: {
    type: 'array',
    description: 'Categories assigned to the article',
    optional: true,
    items: { type: 'string' },
  },
  description: { type: 'string', description: 'Summary or body of the article', optional: true },
  company: {
    type: 'array',
    description: 'Companies mentioned in the article',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Unique ZoomInfo identifier for the company' },
        name: { type: 'string', description: 'Company name' },
      },
    },
  },
} satisfies OutputProperties

const SCOOP_ATTRIBUTES = {
  id: { type: 'string', description: 'ZoomInfo unique identifier for a scoop', optional: true },
  publishedDate: { type: 'string', description: 'Date when a scoop was published', optional: true },
  originalPublishedDate: {
    type: 'string',
    description: 'Date when a scoop was originally published',
    optional: true,
  },
  linkText: { type: 'string', description: 'Link text for a scoop', optional: true },
  link: { type: 'string', description: 'URL for a scoop', optional: true },
  description: {
    type: 'string',
    description: 'Description associated with the scoop',
    optional: true,
  },
  topics: { type: 'array', description: 'Scoop topics', optional: true, items: { type: 'json' } },
  updateText: { type: 'string', description: 'Text related to an updated scoop', optional: true },
  types: {
    type: 'array',
    description: 'Types associated with a scoop',
    optional: true,
    items: { type: 'json' },
  },
  company: {
    type: 'object',
    description: 'Company',
    optional: true,
    properties: {
      id: {
        type: 'string',
        description: 'Unique ZoomInfo identifier for a company',
        optional: true,
      },
      name: { type: 'string', description: 'Company name', optional: true },
    },
  },
  contacts: {
    type: 'array',
    description: 'Contacts associated with a scoop',
    optional: true,
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'number',
          description: 'Unique ZoomInfo identifier for a person',
          optional: true,
        },
        firstName: { type: 'string', description: 'Contact first name', optional: true },
        lastName: { type: 'string', description: 'Contact last name', optional: true },
        jobTitle: {
          type: 'string',
          description: 'Contact job title at current place of employment',
          optional: true,
        },
        jobFunction: {
          type: 'array',
          description: 'Contact job function at their current place of employment',
          optional: true,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Name of the job function', optional: true },
              department: {
                type: 'string',
                description: 'Department associated with the job function',
                optional: true,
              },
            },
          },
        },
      },
    },
  },
} satisfies OutputProperties

const ORG_CHART_ATTRIBUTES = {
  firstName: { type: 'string', description: 'Contact first name', optional: true },
  middleName: { type: 'string', description: 'Contact middle name', optional: true },
  lastName: { type: 'string', description: 'Contact last name', optional: true },
  lastUpdatedDate: {
    type: 'string',
    description: 'Date on which the contact record was last updated',
    optional: true,
  },
  title: {
    type: 'string',
    description: 'Contact job title at current place of employment',
    optional: true,
  },
  hasEmail: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has an email address for the contact',
    optional: true,
  },
  hasDirectPhone: {
    type: 'boolean',
    description: 'Indicates whether ZoomInfo has a direct phone number for the contact',
    optional: true,
  },
  department: {
    type: 'string',
    description: 'Contact department at current place of employment',
    optional: true,
  },
  jobFunction: {
    type: 'string',
    description: 'Contact job function at current place of employment',
    optional: true,
  },
  orgChartTier: {
    type: 'number',
    description: 'Integer representing hierarchy within a department, with 1 being the highest',
    optional: true,
  },
  orgChartSubTier: {
    type: 'number',
    description: 'Secondary tier within orgChartTier',
    optional: true,
  },
  contactAccuracyScore: {
    type: 'number',
    description:
      'This score indicates the likelihood that a contact is reachable and still employed by the company listed',
    optional: true,
  },
  companyId: {
    type: 'string',
    description: 'Unique ZoomInfo identifier for a company',
    optional: true,
  },
  companyName: { type: 'string', description: 'Company name', optional: true },
} satisfies OutputProperties

const TECHNOLOGY_ATTRIBUTES = {
  categoryParent: {
    type: 'string',
    description: 'Parent Category for the retrieved data',
    optional: true,
  },
  category: { type: 'string', description: 'Category for the retrieved data', optional: true },
  vendor: {
    type: 'string',
    description: 'Vendor associated with the data being returned',
    optional: true,
  },
  product: {
    type: 'string',
    description: 'Product associated with the data being returned',
    optional: true,
  },
  attribute: { type: 'string', description: 'Attribute of the technology', optional: true },
  website: {
    type: 'string',
    description: 'Website associated with the data being returned',
    optional: true,
  },
  logo: {
    type: 'string',
    description: 'The URL which can be used to retrieve the logo',
    optional: true,
  },
  domain: {
    type: 'string',
    description: 'Domain associated with the data being returned',
    optional: true,
  },
  createdDate: { type: 'string', description: 'Date when the data was created', optional: true },
  modifiedDate: {
    type: 'string',
    description: 'Date when the data was last modified',
    optional: true,
  },
  description: {
    type: 'string',
    description: 'Description of the data being returned',
    optional: true,
  },
} satisfies OutputProperties

const HASHTAG_ATTRIBUTES = {
  searchString: { type: 'string', description: 'Search string for a hashtag', optional: true },
  displayLabel: { type: 'string', description: 'Display label for a hashtag', optional: true },
  description: {
    type: 'string',
    description: 'Description of the data being returned',
    optional: true,
  },
  group: { type: 'string', description: 'Group associated with the hashtag', optional: true },
  priority: { type: 'number', description: 'Priority of the hashtag', optional: true },
  parentCategory: {
    type: 'string',
    description: 'Parent Category for the retrieved data',
    optional: true,
  },
  displayScore: { type: 'string', description: 'Display score for the hashtag', optional: true },
  hidden: {
    type: 'boolean',
    description: 'Indicates whether the hashtag is hidden',
    optional: true,
  },
  categorizedFlag: {
    type: 'boolean',
    description: 'Indicates whether the hashtag is categorized',
    optional: true,
  },
  label: { type: 'string', description: 'Label for the hashtag', optional: true },
} satisfies OutputProperties

const SIMILAR_COMPANY_ATTRIBUTES = {
  companyName: { type: 'string', description: 'Name of the lookalike company' },
  score: {
    type: 'number',
    description:
      'Similarity score between the input company and the lookalike company, ranging from 0 to 1',
  },
  rank: {
    type: 'number',
    description: 'Rank of the lookalike company in the results, with 1 being the most similar',
  },
  industry: { type: 'string', description: 'Primary industry of the lookalike company' },
  revenueRange: { type: 'string', description: 'Revenue range of the lookalike company' },
  employeeRange: { type: 'string', description: 'Employee count range of the lookalike company' },
  country: { type: 'string', description: 'Country where the lookalike company is headquartered' },
} satisfies OutputProperties

const RECOMMENDED_CONTACT_ATTRIBUTES = {
  rank: {
    type: 'number',
    description: 'Rank of the recommended contact (1-based, lower is better)',
  },
  score: {
    type: 'number',
    description: 'Similarity score between the reference person and the recommended contact',
  },
  reRankingScore: {
    type: 'number',
    description:
      'Re-ranking score of the recommended contact, produced by a machine learning model applied after initial retrieval to refine relevancy using',
  },
  recommendedPersonBrief: {
    type: 'string',
    description:
      "Brief description of the recommended contact's profile, used to explain why this person was recommended",
    optional: true,
  },
} satisfies OutputProperties
const RECOMMENDED_CONTACT_META = {
  sourceType: {
    type: 'string',
    description:
      'Source interaction type used to generate this recommendation, such as copied, exported, viewed, or CRM closed-won contacts',
    optional: true,
  },
  referencePersonId: {
    type: 'number',
    description: 'Unique identifier for a reference person (ZoomInfo Person ID)',
    optional: true,
  },
  referencePersonBrief: {
    type: 'string',
    description:
      "Brief description of the reference person's profile that was used to generate this recommendation",
    optional: true,
  },
} satisfies OutputProperties

const SIMILAR_CONTACT_ATTRIBUTES = {
  rank: {
    type: 'number',
    description:
      'Rank of the lookalike contact, with 1 being the most similar to the reference person',
  },
  score: {
    type: 'number',
    description:
      'Similarity score between the reference person and the lookalike contact, ranging from 0 to 1',
  },
  lookalikePersonBrief: {
    type: 'string',
    description: 'Brief description of the lookalike contact',
  },
} satisfies OutputProperties
const SIMILAR_CONTACT_META = {
  referencePersonId: {
    type: 'number',
    description:
      'Unique identifier for the reference person (ZoomInfo Person ID) that is used to search contact lookalikes',
  },
  referencePersonBrief: {
    type: 'string',
    description: 'Brief description of the reference person used to find lookalike contacts',
  },
} satisfies OutputProperties

const LOOKUP_FIELD_ATTRIBUTES = {
  fieldType: {
    type: 'string',
    description: 'The type of the input lookup field e.g: Long or String',
    optional: true,
  },
  fieldName: { type: 'string', description: 'The name of the lookup field' },
  description: { type: 'string', description: 'The description of the lookup field' },
  accessGranted: {
    type: 'boolean',
    description:
      'The access level of the lookup field is currently limited to input fields and is not available for output fields',
    optional: true,
  },
} satisfies OutputProperties

const USAGE_ATTRIBUTES = {
  usage: {
    type: 'array',
    description: 'List of usage data',
    items: {
      type: 'object',
      properties: {
        limitType: {
          type: 'string',
          description:
            'Type of limit. Options are request, record, uniqueID, webSightsApiRequest, and webSightsApiRecord',
          optional: true,
        },
        description: {
          type: 'string',
          description: 'Description of the limit type',
          optional: true,
        },
        totalLimit: {
          type: 'number',
          description: 'The number of this type of request you are subscribed for',
          optional: true,
        },
        currentUsage: {
          type: 'number',
          description: 'The number of this type of request you have already used',
          optional: true,
        },
        usageRemaining: {
          type: 'number',
          description:
            'The remaining number of this type of request you can make before requiring additional purchase',
          optional: true,
        },
      },
    },
  },
} satisfies OutputProperties

/** Describes a list of JSON:API resources, the shape every ZoomInfo list endpoint returns. */
function resourceList(
  description: string,
  attributes: OutputProperties,
  meta?: OutputProperties
): OutputProperty {
  return {
    type: 'array',
    description,
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'ZoomInfo ID of the record' },
        type: { type: 'string', description: 'ZoomInfo record type' },
        attributes: {
          type: 'object',
          description: 'Record fields',
          optional: true,
          properties: attributes,
        },
        ...(meta
          ? {
              meta: {
                type: 'object' as const,
                description: 'Details about how the record was matched',
                optional: true,
                properties: meta,
              },
            }
          : {}),
      },
    },
  }
}

export const CONTACT_SEARCH_OUTPUT = resourceList(
  'Matching contacts (without emails or phone numbers)',
  CONTACT_SEARCH_ATTRIBUTES
)
export const CONTACT_ENRICH_OUTPUT = resourceList(
  'Enrichment results, one per input with match status and attributes',
  CONTACT_ENRICH_ATTRIBUTES,
  CONTACT_ENRICH_META
)
export const COMPANY_SEARCH_OUTPUT = resourceList('Matching companies', COMPANY_SEARCH_ATTRIBUTES)
export const COMPANY_ENRICH_OUTPUT = resourceList(
  'Enrichment results, one per input with match status and attributes',
  COMPANY_ENRICH_ATTRIBUTES,
  COMPANY_ENRICH_META
)
export const CORPORATE_HIERARCHY_OUTPUT = resourceList(
  'Corporate hierarchies, one per input with match status',
  CORPORATE_HIERARCHY_ATTRIBUTES,
  CORPORATE_HIERARCHY_META
)
export const INTENT_OUTPUT = resourceList(
  'Intent signals with topic, score, audience strength, and company',
  INTENT_ATTRIBUTES
)
export const NEWS_OUTPUT = resourceList('News articles matching the filters', NEWS_ATTRIBUTES)
export const SCOOP_OUTPUT = resourceList('Scoops matching the filters', SCOOP_ATTRIBUTES)
export const ORG_CHART_OUTPUT = resourceList(
  'Contacts in the requested departments, with their org chart tier',
  ORG_CHART_ATTRIBUTES
)
export const TECHNOLOGY_OUTPUT = resourceList(
  'Technologies the company uses',
  TECHNOLOGY_ATTRIBUTES
)
export const HASHTAG_OUTPUT = resourceList('Hashtags assigned to the company', HASHTAG_ATTRIBUTES)
export const SIMILAR_COMPANY_OUTPUT = resourceList(
  'Similar companies, most similar first',
  SIMILAR_COMPANY_ATTRIBUTES
)
export const RECOMMENDED_CONTACT_OUTPUT = resourceList(
  'Recommended contacts, most relevant first',
  RECOMMENDED_CONTACT_ATTRIBUTES,
  RECOMMENDED_CONTACT_META
)
export const SIMILAR_CONTACT_OUTPUT = resourceList(
  'Similar contacts, most similar first',
  SIMILAR_CONTACT_ATTRIBUTES,
  SIMILAR_CONTACT_META
)
export const LOOKUP_FIELD_OUTPUT = resourceList(
  'Fields the endpoint accepts or returns, and whether the account has access to them',
  LOOKUP_FIELD_ATTRIBUTES
)
export const LOOKUP_VALUE_OUTPUT: OutputProperty = resourceList(
  'Accepted values; use the ID or name in search filters',
  {
    name: { type: 'string', description: 'Display name of the value', optional: true },
    category: { type: 'string', description: 'Category (intent topics)', optional: true },
    department: { type: 'string', description: 'Department (intent topics)', optional: true },
    description: { type: 'string', description: 'Description (intent topics)', optional: true },
    jobFunction: { type: 'string', description: 'Job function (intent topics)', optional: true },
    order: { type: 'string', description: 'Ranking order (job titles)', optional: true },
    attribute: { type: 'string', description: 'Attribute (tech products)', optional: true },
    categories: {
      type: 'array',
      description: 'Category names (tech categories)',
      optional: true,
      items: { type: 'string' },
    },
    accessLevel: { type: 'string', description: 'Access level (buying groups)', optional: true },
    isDefault: {
      type: 'boolean',
      description: 'Whether this is the default buying group (buying groups)',
      optional: true,
    },
    personas: {
      type: 'array',
      description: 'Personas in the group (buying groups)',
      optional: true,
      items: {
        type: 'object',
        properties: {
          departmentsAndJobFunctions: {
            type: 'array',
            description: 'Departments and job functions of the persona',
            items: { type: 'string' },
          },
          managementLevels: {
            type: 'array',
            description: 'Management levels of the persona',
            items: { type: 'string' },
          },
          titles: { type: 'json', description: 'Titles of the persona', optional: true },
        },
      },
    },
  }
)
export const INSIGHT_OUTPUT = resourceList('Insights grouped by company', {
  insights: {
    type: 'array',
    description: 'Insights for the company',
    items: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Insight ID', optional: true },
        ziCompanyId: { type: 'number', description: 'ZoomInfo company ID' },
        signalId: { type: 'string', description: 'Signal ID' },
        signalType: { type: 'string', description: 'Signal type, such as zi.funding' },
        signalPayload: {
          type: 'object',
          description: 'Signal details; fields beyond these depend on the signal type',
          open: true,
          properties: {
            displayText: { type: 'string', description: 'Text describing the signal' },
            date: { type: 'string', description: 'When the signal was detected' },
          },
        },
        insightDate: { type: 'string', description: 'Date of the insight', optional: true },
        expiresAt: { type: 'string', description: 'When the insight expires', optional: true },
        createdAt: { type: 'string', description: 'When the insight was created', optional: true },
      },
    },
  },
})
export const USAGE_OUTPUT: OutputProperty = USAGE_ATTRIBUTES.usage
