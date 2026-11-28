import { Router } from "express";
import { createCategory, deleteCategory } from '../../controllers/categories_controller/categories.controller.js';
import { authenticate, authorize } from '../../middlewares/authentication_middleware/authentication.middleware.js';


import { browserMutation } from '../../middlewares/authentication_middleware/browser-security.middleware.js';

const router = Router()
router.use(browserMutation);




router.post('/create', authenticate, authorize(true), createCategory);


router.delete('/delete/:id', authenticate, authorize(true),  deleteCategory);

export default router;