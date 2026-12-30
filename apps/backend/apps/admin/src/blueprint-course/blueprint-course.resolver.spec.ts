import { NestFactory } from '@nestjs/core'
import {
  GraphQLSchemaBuilderModule,
  GraphQLSchemaFactory,
  Query,
  Resolver
} from '@nestjs/graphql'
import { Test, type TestingModule } from '@nestjs/testing'
import { Role } from '@prisma/client'
import { expect } from 'chai'
import {
  getNamedType,
  graphql,
  isObjectType,
  type GraphQLInputObjectType,
  type GraphQLObjectType,
  type GraphQLSchema
} from 'graphql'
import { stub } from 'sinon'
import { AuthenticatedUser, type AuthenticatedRequest } from '@libs/auth'
import { ADMIN_NOT_NEEDED_KEY } from '../../../../libs/auth/src/guard.decorator'
import { BlueprintCourseResolver } from './blueprint-course.resolver'
import { BlueprintCourseService } from './blueprint-course.service'
import type {
  BlueprintCourseInput,
  UpdateBlueprintCourseInput
} from './model/blueprint-course.input'

const user = new AuthenticatedUser(1, 'professor', Role.User)
const req = { user } as AuthenticatedRequest

const input: BlueprintCourseInput = {
  courseTitle: '소프트웨어공학개론',
  courseNum: 'SWE3002',
  semester: '2026 Fall',
  week: 16,
  professor: '김교수'
}

const createdBlueprintCourse = {
  id: 1,
  ...input,
  createdById: user.id
}

const blueprintCourseService = {
  createBlueprintCourse: stub(),
  getBlueprintCourses: stub(),
  getBlueprintCourse: stub(),
  updateBlueprintCourse: stub(),
  deleteBlueprintCourse: stub()
}

describe('BlueprintCourseResolver', () => {
  let resolver: BlueprintCourseResolver

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BlueprintCourseResolver,
        { provide: BlueprintCourseService, useValue: blueprintCourseService }
      ]
    }).compile()

    resolver = module.get<BlueprintCourseResolver>(BlueprintCourseResolver)
  })

  afterEach(() => {
    blueprintCourseService.createBlueprintCourse.reset()
    blueprintCourseService.getBlueprintCourses.reset()
    blueprintCourseService.getBlueprintCourse.reset()
    blueprintCourseService.updateBlueprintCourse.reset()
    blueprintCourseService.deleteBlueprintCourse.reset()
  })

  it('should be defined', () => {
    expect(resolver).to.be.ok
  })

  describe('getBlueprintCourse', () => {
    it('should delegate the course ID and full authenticated user', async () => {
      const course = { ...createdBlueprintCourse, sections: [] }
      blueprintCourseService.getBlueprintCourse.resolves(course)
      expect(await resolver.getBlueprintCourse(req, 17)).to.equal(course)
      expect(
        blueprintCourseService.getBlueprintCourse.calledOnceWithExactly(
          17,
          user
        )
      ).to.be.true
    })

    it('should allow regular users through the admin guard', () => {
      expect(
        Reflect.getMetadata(
          ADMIN_NOT_NEEDED_KEY,
          BlueprintCourseResolver.prototype.getBlueprintCourse
        )
      ).to.equal(true)
    })

    it('should propagate service failures', async () => {
      blueprintCourseService.getBlueprintCourse.rejects(
        new Error('Access denied')
      )
      await expect(resolver.getBlueprintCourse(req, 17)).to.be.rejectedWith(
        'Access denied'
      )
    })
  })

  describe('getBlueprintCourses', () => {
    it('should allow regular authenticated users through the admin guard', () => {
      expect(
        Reflect.getMetadata(
          ADMIN_NOT_NEEDED_KEY,
          BlueprintCourseResolver.prototype.getBlueprintCourses
        )
      ).to.equal(true)
    })

    for (const role of [Role.User, Role.Admin, Role.SuperAdmin]) {
      it(`should pass the authenticated user ID for ${role}`, async () => {
        const request = {
          user: new AuthenticatedUser(42, 'requester', role)
        } as AuthenticatedRequest
        const courses = [{ id: 1, sections: [] }]
        blueprintCourseService.getBlueprintCourses.resolves(courses)
        expect(await resolver.getBlueprintCourses(request)).to.equal(courses)
        expect(
          blueprintCourseService.getBlueprintCourses.calledOnceWithExactly(42)
        ).to.be.true
      })
    }

    it('should preserve an empty result', async () => {
      blueprintCourseService.getBlueprintCourses.resolves([])
      expect(await resolver.getBlueprintCourses(req)).to.deep.equal([])
    })

    it('should propagate service errors', async () => {
      blueprintCourseService.getBlueprintCourses.rejects(
        new Error('Query failed')
      )
      await expect(resolver.getBlueprintCourses(req)).to.be.rejectedWith(
        'Query failed'
      )
    })
  })

  describe('updateBlueprintCourse', () => {
    const updateInput: UpdateBlueprintCourseInput = {
      semester: '2027 Spring',
      email: null
    }

    it('should delegate the course ID, input and full authenticated user', async () => {
      const updated = { ...createdBlueprintCourse, semester: '2027 Spring' }
      blueprintCourseService.updateBlueprintCourse.resolves(updated)

      expect(
        await resolver.updateBlueprintCourse(req, 17, updateInput)
      ).to.equal(updated)
      expect(
        blueprintCourseService.updateBlueprintCourse.calledOnceWithExactly(
          17,
          updateInput,
          user
        )
      ).to.be.true
    })

    it('should allow regular users through the admin guard', () => {
      expect(
        Reflect.getMetadata(
          ADMIN_NOT_NEEDED_KEY,
          BlueprintCourseResolver.prototype.updateBlueprintCourse
        )
      ).to.equal(true)
    })

    it('should propagate service failures', async () => {
      blueprintCourseService.updateBlueprintCourse.rejects(
        new Error('Access denied')
      )
      await expect(
        resolver.updateBlueprintCourse(req, 17, updateInput)
      ).to.be.rejectedWith('Access denied')
    })
  })

  describe('deleteBlueprintCourse', () => {
    it('should delegate the course ID and full authenticated user', async () => {
      blueprintCourseService.deleteBlueprintCourse.resolves(
        createdBlueprintCourse
      )

      expect(await resolver.deleteBlueprintCourse(req, 17)).to.equal(
        createdBlueprintCourse
      )
      expect(
        blueprintCourseService.deleteBlueprintCourse.calledOnceWithExactly(
          17,
          user
        )
      ).to.be.true
    })

    it('should allow regular users through the admin guard', () => {
      expect(
        Reflect.getMetadata(
          ADMIN_NOT_NEEDED_KEY,
          BlueprintCourseResolver.prototype.deleteBlueprintCourse
        )
      ).to.equal(true)
    })

    it('should propagate service failures', async () => {
      blueprintCourseService.deleteBlueprintCourse.rejects(
        new Error('Blueprint has sections')
      )
      await expect(resolver.deleteBlueprintCourse(req, 17)).to.be.rejectedWith(
        'Blueprint has sections'
      )
    })
  })

  describe('createBlueprintCourse', () => {
    it('should call service with input and request user', async () => {
      blueprintCourseService.createBlueprintCourse.resolves(
        createdBlueprintCourse
      )

      await resolver.createBlueprintCourse(req, input)

      expect(blueprintCourseService.createBlueprintCourse.calledOnce).to.be.true
      expect(
        blueprintCourseService.createBlueprintCourse.calledOnceWithExactly(
          input,
          user
        )
      ).to.be.true
    })

    it('should return the result of service as is', async () => {
      blueprintCourseService.createBlueprintCourse.resolves(
        createdBlueprintCourse
      )

      const res = await resolver.createBlueprintCourse(req, input)

      expect(res).to.equal(createdBlueprintCourse)
    })
  })
})

// GraphQL schema requires a Query root type, so add a minimal one for building.
@Resolver()
class SchemaRootResolver {
  @Query(() => Boolean)
  ping() {
    return true
  }
}

describe('BlueprintCourseResolver GraphQL schema', () => {
  let schema: GraphQLSchema

  before(async () => {
    const app = await NestFactory.create(GraphQLSchemaBuilderModule, {
      logger: false
    })
    await app.init()
    schema = await app
      .get(GraphQLSchemaFactory)
      .create([BlueprintCourseResolver, SchemaRootResolver])
    await app.close()
  })

  it('should expose detail fields and require an integer course ID', () => {
    const field = schema.getQueryType()!.getFields().getBlueprintCourse
    expect(String(field.type)).to.equal('BlueprintCourseDetailOutput!')
    expect(field.args.map((arg) => [arg.name, String(arg.type)])).to.deep.equal(
      [['blueprintCourseId', 'Int!']]
    )
    const detail = getNamedType(field.type) as GraphQLObjectType
    const basic = schema.getType('BlueprintCourseOutput') as GraphQLObjectType
    expect(Object.keys(detail.getFields())).to.have.members([
      ...Object.keys(basic.getFields()),
      'sections'
    ])
    expect(String(detail.getFields().sections.type)).to.equal(
      '[BlueprintSectionOutput!]!'
    )
  })

  for (const query of [
    'getBlueprintCourses',
    'getBlueprintCourse(blueprintCourseId: 1)'
  ]) {
    it(`should expose only supported section fields in ${query}`, () => {
      const queryName = query.split('(')[0]
      const output = getNamedType(
        schema.getQueryType()!.getFields()[queryName].type
      ) as GraphQLObjectType
      const section = getNamedType(
        output.getFields().sections.type
      ) as GraphQLObjectType
      expect(Object.keys(section.getFields())).to.have.members([
        'id',
        'groupName',
        'config',
        'memberNum',
        'courseInfo'
      ])
    })

    it(`should reject unloaded section relations and invitation in ${query}`, async () => {
      const lookup = stub()
      const result = await graphql({
        schema,
        source: `{ ${query} {
          sections { assignment { id } userGroup { userId } invitation }
        } }`,
        rootValue: {
          getBlueprintCourses: lookup,
          getBlueprintCourse: lookup
        }
      })
      for (const field of ['assignment', 'userGroup', 'invitation']) {
        expect(
          result.errors?.some((error) =>
            error.message.includes(
              `Cannot query field "${field}" on type "BlueprintSectionOutput"`
            )
          )
        ).to.be.true
      }
      expect(lookup.called).to.be.false
    })

    for (const relation of ['group', 'blueprintCourse']) {
      it(`should reject unloaded courseInfo.${relation} in ${query}`, async () => {
        const lookup = stub()
        const result = await graphql({
          schema,
          source: `{ ${query} { sections { courseInfo { ${relation} { id } } } } }`,
          rootValue: {
            getBlueprintCourses: lookup,
            getBlueprintCourse: lookup
          }
        })
        expect(result.errors?.[0].message).to.include(
          `Cannot query field "${relation}" on type "SectionCourseInfoOutput"`
        )
        expect(lookup.called).to.be.false
      })
    }

    it(`should preserve section course information in ${query}`, async () => {
      const courseInfo = {
        groupId: 101,
        blueprintCourseId: 1,
        classNum: 41,
        courseNum: 'SWE2015',
        semester: '2026 Fall',
        professor: 'Professor',
        week: 16,
        email: null,
        website: null,
        office: null,
        phoneNum: null
      }
      const course = { sections: [{ courseInfo }] }
      const result = await graphql({
        schema,
        source: `{ ${query} {
          sections { courseInfo {
            groupId blueprintCourseId classNum courseNum semester professor
            week email website office phoneNum
          } }
        } }`,
        rootValue: {
          getBlueprintCourses: [course],
          getBlueprintCourse: course
        }
      })
      expect(result.errors).to.equal(undefined)
      const data = JSON.parse(JSON.stringify(result.data))
      const actual =
        query === 'getBlueprintCourses'
          ? data.getBlueprintCourses[0]
          : data.getBlueprintCourse
      expect(actual.sections[0].courseInfo).to.deep.equal({
        ...courseInfo,
        groupId: '101'
      })
    })

    it(`should reject unsupported section counts in ${query}`, async () => {
      const lookup = stub()
      const result = await graphql({
        schema,
        source: `{ ${query} { sections { _count { assignment } } } }`,
        rootValue: {
          getBlueprintCourses: lookup,
          getBlueprintCourse: lookup
        }
      })
      expect(result.errors?.[0].message).to.include(
        'Cannot query field "_count" on type "BlueprintSectionOutput"'
      )
      expect(lookup.called).to.be.false
    })
  }

  for (const argument of [
    '',
    '(blueprintCourseId: null)',
    '(blueprintCourseId: "1")',
    '(blueprintCourseId: 1.5)'
  ]) {
    it(`should reject an invalid detail argument: ${argument || 'missing'}`, async () => {
      const lookup = stub()
      const result = await graphql({
        schema,
        source: `{ getBlueprintCourse${argument} { id } }`,
        rootValue: { getBlueprintCourse: lookup }
      })
      expect(result.errors).to.have.length.greaterThan(0)
      expect(lookup.called).to.be.false
    })
  }

  it('should serialize all basic detail fields, nullable contacts, and sections', async () => {
    const course = {
      ...createdBlueprintCourse,
      email: null,
      website: null,
      office: 'Room 1',
      phoneNum: null,
      createTime: new Date('2026-11-14T00:00:00Z'),
      updateTime: new Date('2026-11-14T01:00:00Z'),
      sections: [
        {
          id: 101,
          groupName: 'Section 1',
          memberNum: 0,
          courseInfo: { classNum: 1 }
        }
      ]
    }
    const lookup = stub().returns(course)
    const result = await graphql({
      schema,
      source: `{
        getBlueprintCourse(blueprintCourseId: 1) {
          id courseTitle courseNum semester week professor createdById
          email website office phoneNum createTime updateTime
          sections { id groupName memberNum courseInfo { classNum } }
        }
      }`,
      rootValue: { getBlueprintCourse: lookup }
    })
    expect(result.errors).to.equal(undefined)
    expect(lookup.firstCall.args[0]).to.deep.equal({ blueprintCourseId: 1 })
    expect(JSON.parse(JSON.stringify(result.data))).to.deep.equal({
      getBlueprintCourse: {
        ...course,
        id: String(course.id),
        createTime: course.createTime.toISOString(),
        updateTime: course.updateTime.toISOString(),
        sections: course.sections.map((section) => ({
          ...section,
          id: String(section.id)
        }))
      }
    })
  })

  it('should serialize a detail response without sections', async () => {
    const result = await graphql({
      schema,
      source:
        '{ getBlueprintCourse(blueprintCourseId: 1) { id sections { id } } }',
      rootValue: { getBlueprintCourse: { id: 1, sections: [] } }
    })
    expect(result.errors).to.equal(undefined)
    expect(JSON.parse(JSON.stringify(result.data))).to.deep.equal({
      getBlueprintCourse: { id: '1', sections: [] }
    })
  })

  it('should expose a non-null list with the agreed summary fields', () => {
    const query = schema.getQueryType()!.getFields().getBlueprintCourses
    expect(String(query.type)).to.equal('[BlueprintCourseListItemOutput!]!')
    expect(query.args).to.be.empty
    const item = getNamedType(query.type) as GraphQLObjectType
    expect(Object.keys(item.getFields())).to.have.members([
      'id',
      'courseTitle',
      'courseNum',
      'semester',
      'sections'
    ])
    expect(String(item.getFields().sections.type)).to.equal(
      '[BlueprintSectionOutput!]!'
    )
  })

  it('should serialize section fields and empty sections through GraphQL', async () => {
    const courses = [
      {
        id: 1,
        courseTitle: 'Course',
        courseNum: 'SWE2015',
        semester: '2026 Fall',
        sections: [
          {
            id: 101,
            groupName: 'Section 41',
            config: { showOnList: true },
            memberNum: 0,
            courseInfo: { classNum: 41 }
          }
        ]
      },
      {
        id: 2,
        courseTitle: 'Empty',
        courseNum: 'SWE3004',
        semester: '2026 Fall',
        sections: []
      }
    ]
    const result = await graphql({
      schema,
      source: `{
        getBlueprintCourses {
          id courseTitle courseNum semester
          sections { id groupName config memberNum courseInfo { classNum } }
        }
      }`,
      rootValue: { getBlueprintCourses: courses }
    })
    expect(result.errors).to.equal(undefined)
    expect(JSON.parse(JSON.stringify(result.data))).to.deep.equal({
      getBlueprintCourses: courses.map((course) => ({
        ...course,
        id: String(course.id),
        sections: course.sections.map((section) => ({
          ...section,
          id: String(section.id)
        }))
      }))
    })
  })

  it('should serialize an empty course list', async () => {
    const result = await graphql({
      schema,
      source: '{ getBlueprintCourses { id } }',
      rootValue: { getBlueprintCourses: [] }
    })
    expect(result.errors).to.equal(undefined)
    expect(result.data?.getBlueprintCourses).to.deep.equal([])
  })

  it('should expose updateBlueprintCourse with an all-optional input', () => {
    const field = schema.getMutationType()!.getFields().updateBlueprintCourse
    expect(String(field.type)).to.equal('BlueprintCourseOutput!')
    expect(field.args.map((arg) => [arg.name, String(arg.type)])).to.deep.equal(
      [
        ['blueprintCourseId', 'Int!'],
        ['input', 'UpdateBlueprintCourseInput!']
      ]
    )

    const inputType = schema.getType(
      'UpdateBlueprintCourseInput'
    ) as GraphQLInputObjectType
    const fields = Object.values(inputType.getFields()).map((inputField) => [
      inputField.name,
      String(inputField.type)
    ])
    // Every field can be omitted, and section-specific fields are not accepted.
    expect(fields).to.have.deep.members([
      ['courseTitle', 'String'],
      ['courseNum', 'String'],
      ['semester', 'String'],
      ['week', 'Int'],
      ['professor', 'String'],
      ['email', 'String'],
      ['website', 'String'],
      ['office', 'String'],
      ['phoneNum', 'String']
    ])
  })

  it('should expose deleteBlueprintCourse returning the deleted course', () => {
    const field = schema.getMutationType()!.getFields().deleteBlueprintCourse
    expect(String(field.type)).to.equal('BlueprintCourseOutput!')
    expect(field.args.map((arg) => [arg.name, String(arg.type)])).to.deep.equal(
      [['blueprintCourseId', 'Int!']]
    )
  })

  it('should not expose fields that the service does not populate', () => {
    const mutation = schema.getMutationType() as GraphQLObjectType
    const returnType = getNamedType(
      mutation.getFields().createBlueprintCourse.type
    )

    expect(isObjectType(returnType)).to.be.true
    const fields = Object.keys((returnType as GraphQLObjectType).getFields())
    for (const field of [
      '_count',
      'createdBy',
      'courseInfo',
      'blueprintAssignment'
    ]) {
      expect(fields).to.not.include(field)
    }
    expect(fields).to.include.members([
      'id',
      'courseTitle',
      'courseNum',
      'semester',
      'week',
      'professor',
      'createdById'
    ])
  })
})
